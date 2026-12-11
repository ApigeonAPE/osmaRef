import net from 'node:net';
import tls from 'node:tls';
import type { IrcSocketTarget } from '@osmaref/adapters';

export type ProxyEntry =
  | { type: 'direct' }
  | { type: 'http'; host: string; port: number }
  | { type: 'https'; host: string; port: number }
  | { type: 'socks5'; host: string; port: number };

export type ElectronFetch = (input: string | Request, init?: RequestInit) => Promise<Response>;

export interface AppFetchOptions {
  ignoreSystemProxy: () => boolean;
  /** Electron `net.fetch` (uses Chromium network stack + system proxy). */
  electronFetch?: ElectronFetch;
  /** Direct Node `fetch` (ignores system proxy). */
  directFetch?: typeof fetch;
}

/**
 * Returns a `fetch` implementation that follows the operating system proxy
 * when `ignoreSystemProxy` is false (via Electron's `net.fetch`) and bypasses
 * it via Node's native `fetch` when `ignoreSystemProxy` is true.
 */
export function createAppFetch(options: AppFetchOptions): typeof fetch {
  const direct = options.directFetch ?? globalThis.fetch;
  return (input, init) => {
    if (options.ignoreSystemProxy() || !options.electronFetch) {
      return direct(input, init);
    }
    const target = input instanceof URL ? input.toString() : input;
    return options.electronFetch(target, init);
  };
}

/**
 * Parses an Electron `session.resolveProxy()` PAC string such as
 * `"PROXY 127.0.0.1:7890; SOCKS5 [::1]:7891; DIRECT"`.
 */
export function parseProxyString(pac: string): ProxyEntry[] {
  const entries: ProxyEntry[] = [];
  for (const raw of pac.split(';')) {
    const part = raw.trim();
    if (!part) continue;
    const upper = part.toUpperCase();
    if (upper === 'DIRECT') {
      entries.push({ type: 'direct' });
      continue;
    }
    const space = part.search(/\s+/);
    if (space < 0) continue;
    const scheme = part.slice(0, space).toUpperCase();
    const endpoint = part.slice(space).trim();
    const parsed = parseHostPort(endpoint);
    if (!parsed) continue;
    if (scheme === 'PROXY' || scheme === 'HTTP') {
      entries.push({ type: 'http', ...parsed });
    } else if (scheme === 'HTTPS') {
      entries.push({ type: 'https', ...parsed });
    } else if (scheme === 'SOCKS5' || scheme === 'SOCKS') {
      entries.push({ type: 'socks5', ...parsed });
    }
  }
  return entries.length > 0 ? entries : [{ type: 'direct' }];
}

function parseHostPort(value: string): { host: string; port: number } | null {
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0 || value[end + 1] !== ':') return null;
    const host = value.slice(1, end);
    const port = Number(value.slice(end + 2));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const colon = value.lastIndexOf(':');
  if (colon <= 0) return null;
  const host = value.slice(0, colon);
  const port = Number(value.slice(colon + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

export interface IrcProxyConnectorOptions {
  ignoreSystemProxy: () => boolean;
  /** Typically `(url) => session.defaultSession.resolveProxy(url)`. */
  resolveProxy?: (url: string) => Promise<string>;
}

/**
 * Connects a TCP (or TLS) socket for Bancho IRC, tunneling through the
 * operating system's HTTP CONNECT or SOCKS5 proxy unless `ignoreSystemProxy`
 * is enabled.
 */
export function createIrcSocketConnector(
  options: IrcProxyConnectorOptions,
): (target: IrcSocketTarget) => Promise<net.Socket | tls.TLSSocket> {
  return async (target) => {
    if (options.ignoreSystemProxy() || !options.resolveProxy) {
      return connectDirect(target);
    }
    let proxies: ProxyEntry[];
    try {
      const pac = await options.resolveProxy(`https://${target.host}:${target.port}`);
      proxies = parseProxyString(pac);
    } catch {
      return connectDirect(target);
    }

    let lastError: unknown = null;
    for (const entry of proxies) {
      try {
        if (entry.type === 'direct') {
          return await connectDirect(target);
        }
        if (entry.type === 'http' || entry.type === 'https') {
          return await connectViaHttpProxy(entry, target);
        }
        return await connectViaSocks5Proxy(entry, target);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('could not connect to IRC');
  };
}

function connectDirect(target: IrcSocketTarget): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = target.useTls
      ? tls.connect({ host: target.host, port: target.port, servername: target.host })
      : net.connect({ host: target.host, port: target.port });
    const readyEvent = target.useTls ? 'secureConnect' : 'connect';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`IRC connection to ${target.host}:${target.port} timed out`));
    }, target.timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off(readyEvent, onReady);
      socket.off('error', onError);
    };
    const onReady = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (error: Error) => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    socket.once(readyEvent, onReady);
    socket.once('error', onError);
  });
}

function upgradeToTls(
  socket: net.Socket,
  host: string,
  timeoutMs: number,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({ socket, servername: host });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error(`TLS handshake with ${host} timed out`));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      tlsSocket.off('secureConnect', onReady);
      tlsSocket.off('error', onError);
    };
    const onReady = () => {
      cleanup();
      resolve(tlsSocket);
    };
    const onError = (error: Error) => {
      cleanup();
      tlsSocket.destroy();
      reject(error);
    };
    tlsSocket.once('secureConnect', onReady);
    tlsSocket.once('error', onError);
  });
}

function connectRawTcp(
  host: string,
  port: number,
  useTls: boolean,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket: net.Socket = useTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const readyEvent = useTls ? 'secureConnect' : 'connect';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`proxy connection to ${host}:${port} timed out`));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off(readyEvent, onReady);
      socket.off('error', onError);
    };
    const onReady = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (error: Error) => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    socket.once(readyEvent, onReady);
    socket.once('error', onError);
  });
}

async function connectViaHttpProxy(
  proxy: { type: 'http' | 'https'; host: string; port: number },
  target: IrcSocketTarget,
): Promise<net.Socket | tls.TLSSocket> {
  const socket = await connectRawTcp(proxy.host, proxy.port, proxy.type === 'https', target.timeoutMs);
  try {
    const authority = target.host.includes(':')
      ? `[${target.host}]:${target.port}`
      : `${target.host}:${target.port}`;
    await new Promise<void>((resolve, reject) => {
      let buffer = Buffer.alloc(0);
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`HTTP proxy CONNECT to ${authority} timed out`));
      }, target.timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        socket.off('data', onData);
        socket.off('error', onError);
        socket.off('close', onClose);
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('HTTP proxy closed connection during CONNECT'));
      };
      const onData = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) {
          if (buffer.length > 16_384) {
            cleanup();
            reject(new Error('HTTP proxy response headers too large'));
          }
          return;
        }
        cleanup();
        const headerText = buffer.subarray(0, end).toString('latin1');
        const statusLine = headerText.split('\r\n', 1)[0] ?? '';
        const match = /^HTTP\/\d+\.\d+\s+(\d{3})/i.exec(statusLine);
        const status = match ? Number(match[1]) : 0;
        if (status !== 200) {
          reject(new Error(`HTTP proxy rejected CONNECT (${statusLine || 'invalid response'})`));
          return;
        }
        const rest = buffer.subarray(end + 4);
        if (rest.length > 0) socket.unshift(rest);
        resolve();
      };

      socket.on('data', onData);
      socket.once('error', onError);
      socket.once('close', onClose);
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: keep-alive\r\n\r\n`);
    });

    if (target.useTls) {
      return await upgradeToTls(socket, target.host, target.timeoutMs);
    }
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function connectViaSocks5Proxy(
  proxy: { host: string; port: number },
  target: IrcSocketTarget,
): Promise<net.Socket | tls.TLSSocket> {
  const socket = await connectRawTcp(proxy.host, proxy.port, false, target.timeoutMs);
  try {
    // 1. Greeting: SOCKS5, 1 auth method (0x00 = no auth).
    socket.write(Buffer.from([0x05, 0x01, 0x00]));
    const greeting = await readExact(socket, 2, target.timeoutMs);
    if (greeting[0] !== 0x05 || greeting[1] !== 0x00) {
      throw new Error(`SOCKS5 proxy rejected authentication (method=${greeting[1]})`);
    }

    // 2. CONNECT request.
    const addr = encodeSocks5Address(target.host);
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(target.port, 0);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addr, portBuf]));

    // 3. Reply header: VER(1) REP(1) RSV(1) ATYP(1).
    const header = await readExact(socket, 4, target.timeoutMs);
    if (header[0] !== 0x05) {
      throw new Error(`unexpected SOCKS5 reply version ${header[0]}`);
    }
    if (header[1] !== 0x00) {
      throw new Error(`SOCKS5 proxy CONNECT failed (code=${header[1]})`);
    }
    const atyp = header[3];
    if (atyp === 0x01) {
      await readExact(socket, 4 + 2, target.timeoutMs);
    } else if (atyp === 0x04) {
      await readExact(socket, 16 + 2, target.timeoutMs);
    } else if (atyp === 0x03) {
      const lenBuf = await readExact(socket, 1, target.timeoutMs);
      await readExact(socket, lenBuf[0]! + 2, target.timeoutMs);
    } else {
      throw new Error(`unsupported SOCKS5 address type ${atyp}`);
    }

    if (target.useTls) {
      return await upgradeToTls(socket, target.host, target.timeoutMs);
    }
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

function encodeSocks5Address(host: string): Buffer {
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    return Buffer.from([0x01, ...host.split('.').map((octet) => Number(octet))]);
  }
  const hostBuf = Buffer.from(host, 'utf8');
  if (hostBuf.length > 255) throw new Error('SOCKS5 target hostname is too long');
  return Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
}

function readExact(socket: net.Socket, length: number, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let remaining = length;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('SOCKS5 proxy handshake timed out'));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('readable', onReadable);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('SOCKS5 proxy closed connection during handshake'));
    };
    const onReadable = () => {
      while (remaining > 0) {
        const chunk = socket.read(remaining) as Buffer | null;
        if (!chunk) {
          const partial = socket.read() as Buffer | null;
          if (!partial) return;
          if (partial.length > remaining) {
            chunks.push(partial.subarray(0, remaining));
            socket.unshift(partial.subarray(remaining));
            remaining = 0;
            break;
          }
          chunks.push(partial);
          remaining -= partial.length;
        } else {
          chunks.push(chunk);
          remaining -= chunk.length;
        }
      }
      cleanup();
      resolve(chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks));
    };

    socket.on('readable', onReadable);
    socket.once('error', onError);
    socket.once('close', onClose);
    onReadable();
  });
}
