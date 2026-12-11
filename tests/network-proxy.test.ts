import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { IrcClient } from '@osmaref/adapters';
import {
  createAppFetch,
  createIrcSocketConnector,
  parseProxyString,
} from '../apps/desktop/src/main/network';

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('unexpected server address'));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Minimal IRC server that completes registration on PASS/NICK/USER. */
function createMockIrcServer() {
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\r\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('USER ')) {
          socket.write(':cho.ppy.sh 001 tester :Welcome to Bancho\r\n');
        }
      }
    });
  });
  return server;
}

describe('network system proxy support', () => {
  it('parses Electron resolveProxy PAC strings', () => {
    expect(parseProxyString('DIRECT')).toEqual([{ type: 'direct' }]);
    expect(parseProxyString('')).toEqual([{ type: 'direct' }]);
    expect(
      parseProxyString('PROXY 127.0.0.1:7890; SOCKS5 [::1]:7891; HTTPS proxy.local:8443; DIRECT'),
    ).toEqual([
      { type: 'http', host: '127.0.0.1', port: 7890 },
      { type: 'socks5', host: '::1', port: 7891 },
      { type: 'https', host: 'proxy.local', port: 8443 },
      { type: 'direct' },
    ]);
  });

  it('switches HTTP fetch between Electron net.fetch and direct fetch', async () => {
    let ignore = false;
    const electronFetch = vi.fn(async () => new Response('via-proxy')) as unknown as typeof fetch;
    const directFetch = vi.fn(async () => new Response('direct')) as unknown as typeof fetch;
    const appFetch = createAppFetch({
      ignoreSystemProxy: () => ignore,
      electronFetch,
      directFetch,
    });

    const first = await appFetch('https://example.com');
    expect(await first.text()).toBe('via-proxy');
    expect(electronFetch).toHaveBeenCalledTimes(1);
    expect(directFetch).not.toHaveBeenCalled();

    ignore = true;
    const second = await appFetch('https://example.com');
    expect(await second.text()).toBe('direct');
    expect(directFetch).toHaveBeenCalledTimes(1);
  });

  it('tunnels IRC through an HTTP CONNECT proxy unless ignored', async () => {
    const ircServer = createMockIrcServer();
    const ircPort = await listen(ircServer);

    let proxyHitTarget: string | null = null;
    const httpProxy = net.createServer((clientSocket) => {
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        clientSocket.off('data', onData);
        const firstLine = buf.subarray(0, end).toString('latin1').split('\r\n', 1)[0] ?? '';
        const match = /^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/1\.1$/i.exec(firstLine);
        if (!match) {
          clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
          return;
        }
        proxyHitTarget = `${match[1]}:${match[2]}`;
        const upstream = net.connect({ host: match[1]!, port: Number(match[2]) }, () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          const rest = buf.subarray(end + 4);
          if (rest.length > 0) upstream.write(rest);
          clientSocket.pipe(upstream);
          upstream.pipe(clientSocket);
        });
        upstream.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => upstream.destroy());
      };
      clientSocket.on('data', onData);
    });
    const proxyPort = await listen(httpProxy);

    try {
      let ignore = false;
      const resolveProxy = vi.fn(async () => `PROXY 127.0.0.1:${proxyPort}`);
      const connectSocket = createIrcSocketConnector({
        ignoreSystemProxy: () => ignore,
        resolveProxy,
      });

      const viaProxy = new IrcClient({
        host: '127.0.0.1',
        port: ircPort,
        username: 'tester',
        password: 'secret',
        connectSocket,
      });
      await viaProxy.connect();
      expect(viaProxy.isConnected).toBe(true);
      expect(proxyHitTarget).toBe(`127.0.0.1:${ircPort}`);
      expect(resolveProxy).toHaveBeenCalledTimes(1);
      await viaProxy.disconnect();

      // Ignoring system proxy connects directly without consulting resolveProxy.
      ignore = true;
      proxyHitTarget = null;
      const direct = new IrcClient({
        host: '127.0.0.1',
        port: ircPort,
        username: 'tester',
        password: 'secret',
        connectSocket,
      });
      await direct.connect();
      expect(direct.isConnected).toBe(true);
      expect(proxyHitTarget).toBeNull();
      expect(resolveProxy).toHaveBeenCalledTimes(1);
      await direct.disconnect();
    } finally {
      await closeServer(httpProxy);
      await closeServer(ircServer);
    }
  });

  it('tunnels IRC through a SOCKS5 proxy', async () => {
    const ircServer = createMockIrcServer();
    const ircPort = await listen(ircServer);

    let socksTarget: string | null = null;
    const socksProxy = net.createServer((clientSocket) => {
      let stage: 'greeting' | 'request' = 'greeting';
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === 'greeting') {
          if (buf.length < 3) return;
          buf = buf.subarray(2 + buf[1]!);
          stage = 'request';
          clientSocket.write(Buffer.from([0x05, 0x00]));
        }
        if (stage === 'request') {
          if (buf.length < 4) return;
          const atyp = buf[3];
          let host = '';
          let headerLen = 0;
          if (atyp === 0x01) {
            if (buf.length < 10) return;
            host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
            headerLen = 10;
          } else if (atyp === 0x03) {
            const len = buf[4] ?? 0;
            if (buf.length < 7 + len) return;
            host = buf.subarray(5, 5 + len).toString('utf8');
            headerLen = 7 + len;
          } else {
            clientSocket.destroy();
            return;
          }
          const port = buf.readUInt16BE(headerLen - 2);
          const rest = buf.subarray(headerLen);
          clientSocket.off('data', onData);
          socksTarget = `${host}:${port}`;
          const upstream = net.connect({ host, port }, () => {
            clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            if (rest.length > 0) upstream.write(rest);
            clientSocket.pipe(upstream);
            upstream.pipe(clientSocket);
          });
          upstream.on('error', () => clientSocket.destroy());
          clientSocket.on('error', () => upstream.destroy());
        }
      };
      clientSocket.on('data', onData);
    });
    const proxyPort = await listen(socksProxy);

    try {
      const connectSocket = createIrcSocketConnector({
        ignoreSystemProxy: () => false,
        resolveProxy: async () => `SOCKS5 127.0.0.1:${proxyPort}`,
      });
      const client = new IrcClient({
        host: '127.0.0.1',
        port: ircPort,
        username: 'tester',
        password: 'secret',
        connectSocket,
      });
      await client.connect();
      expect(client.isConnected).toBe(true);
      expect(socksTarget).toBe(`127.0.0.1:${ircPort}`);
      await client.disconnect();
    } finally {
      await closeServer(socksProxy);
      await closeServer(ircServer);
    }
  });
});
