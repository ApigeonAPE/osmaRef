import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import {
  LineBuffer,
  parseIrcLine,
  toPrivmsg,
  type IrcMessage,
  type Privmsg,
} from './parser';
import { unwrapCtcpAction } from './bancho';
import type { IrcWireMessage } from '@osmaref/contracts';

const DEFAULT_SEND_INTERVAL_MS = 100;

interface QueuedMessage {
  wire: IrcWireMessage;
  line: string;
  resolve: () => void;
  reject: (error: Error) => void;
}

export interface IrcSocketTarget {
  host: string;
  port: number;
  useTls: boolean;
  timeoutMs: number;
}

export interface IrcClientOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  useTls?: boolean;
  realname?: string;
  /** Milliseconds to wait for the welcome numeric. */
  connectTimeoutMs?: number;
  /** Idle milliseconds before sending a keep-alive PING (default 45s; 0 disables). */
  pingIntervalMs?: number;
  /** Milliseconds to wait for any server response after a keep-alive PING (default 15s). */
  pongTimeoutMs?: number;
  /** Minimum milliseconds between outgoing PRIVMSG/NOTICE lines (default 100; 0 disables). */
  sendIntervalMs?: number;
  /** Optional custom socket factory (e.g. to tunnel through a system proxy). */
  connectSocket?: (target: IrcSocketTarget) => Promise<net.Socket | tls.TLSSocket>;
  /** Observes every PRIVMSG/NOTICE that crosses the wire; never rewrites them. */
  onWireMessage?: (message: IrcWireMessage) => void;
}

/**
 * Minimal IRC client tailored to Bancho.
 *
 * Bancho implements only a subset of IRC, so this client deliberately avoids
 * CAP negotiation, SASL and other extensions. The IRC password is the token from
 * the osu! account settings page, not the account password.
 */
export class IrcClient extends EventEmitter {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private readonly lines = new LineBuffer();
  private readonly options: IrcClientOptions;
  private connected = false;
  private lastServerError: string | null = null;
  private readonly serverMessages: string[] = [];
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private readonly sendQueue: QueuedMessage[] = [];
  private sendTimer: NodeJS.Timeout | null = null;
  private lastMessageSentAt: number | null = null;

  constructor(options: IrcClientOptions) {
    super();
    this.options = options;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  async connect(): Promise<void> {
    if (this.socket) {
      throw new Error('IRC client is already connecting or connected');
    }
    this.serverMessages.length = 0;
    this.lastServerError = null;

    await this.attempt(this.options);
  }

  private attempt(options: IrcClientOptions): Promise<void> {
    this.connected = false;
    this.lines.reset();
    this.clearSendQueue(new Error('IRC socket is not connected'));
    this.serverMessages.length = 0;
    this.lastServerError = null;

    return new Promise<void>((resolve, reject) => {
      const timeoutMs = options.connectTimeoutMs ?? 20_000;
      let settled = false;

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.off('welcomed', onWelcome);
        this.off('error', onError);
        if (error) reject(error);
        else resolve();
      };

      const onWelcome = () => finish();
      const onError = (error: Error) => finish(error);

      const timer = setTimeout(() => {
        finish(new Error(`IRC connection to ${options.host}:${options.port} timed out`));
        this.destroy();
      }, timeoutMs);

      this.once('welcomed', onWelcome);
      this.once('error', onError);

      const attach = (socket: net.Socket | tls.TLSSocket, alreadyReady: boolean) => {
        if (settled) {
          socket.destroy();
          return;
        }
        this.socket = socket;
        socket.setEncoding('utf8');
        socket.setNoDelay(true);
        socket.setKeepAlive?.(true, 30_000);

        const sendLogin = () => {
          this.send(`PASS ${options.password}`);
          this.send(`NICK ${options.username}`);
          this.send(`USER ${options.username} 0 * :${options.realname ?? 'osmaRef referee client'}`);
        };

        socket.on('data', (chunk: string) => {
          for (const line of this.lines.push(chunk)) {
            this.handleLine(line);
          }
        });

        socket.on('error', (error: Error) => {
          const tlsHint =
            options.useTls && /EPROTO|wrong version|handshake|ECONNRESET/i.test(error.message)
              ? ` TLS handshake failed on ${options.host}:${options.port}; Bancho uses 6667 without TLS, so only enable TLS with port 6697.`
              : '';
          this.emit('error', new Error(`${error.message}${tlsHint}`, { cause: error }));
        });

        socket.on('close', () => {
          const wasConnected = this.connected;
          this.connected = false;
          this.clearHeartbeat();
          this.clearSendQueue(new Error('IRC socket is not connected'));
          if (this.socket === socket) this.socket = null;
          this.lines.reset();
          finish(new Error(formatIrcLoginFailure(this.serverMessages, this.lastServerError)));
          if (wasConnected) {
            this.emit('disconnected', 'socket closed');
          }
        });

        if (alreadyReady) {
          sendLogin();
        } else {
          const readyEvent = options.useTls ? 'secureConnect' : 'connect';
          socket.once(readyEvent, sendLogin);
        }
      };

      if (options.connectSocket) {
        options
          .connectSocket({
            host: options.host,
            port: options.port,
            useTls: Boolean(options.useTls),
            timeoutMs,
          })
          .then((socket) => attach(socket, true))
          .catch((error: unknown) => {
            finish(error instanceof Error ? error : new Error(String(error)));
          });
      } else {
        const socket = options.useTls
          ? tls.connect({ host: options.host, port: options.port, servername: options.host })
          : net.connect({ host: options.host, port: options.port });
        attach(socket, false);
      }
    });
  }

  disconnect(reason = 'leaving'): void {
    if (!this.socket) return;
    try {
      this.send(`QUIT :${reason}`);
    } catch {
      // best effort
    }
    this.destroy();
  }

  join(channel: string): void {
    this.send(`JOIN ${channel}`);
  }

  part(channel: string, reason = 'leaving'): void {
    this.send(`PART ${channel} :${reason}`);
  }

  privmsg(target: string, text: string): Promise<void> {
    const lines = text.split(/\r?\n/);
    const tasks = lines.map((line) =>
      this.enqueueMessage(
        {
          at: '',
          channel: target.startsWith('#') ? target : '',
          direction: 'out',
          command: 'PRIVMSG',
          nick: this.options.username,
          target,
          text: line,
          action: unwrapCtcpAction(line) !== null,
        },
        `PRIVMSG ${target} :${line}`,
      ),
    );
    if (tasks.length === 1) return tasks[0]!;
    return Promise.all(tasks).then(() => undefined);
  }

  notice(target: string, text: string): Promise<void> {
    return this.enqueueMessage(
      {
        at: '',
        channel: target.startsWith('#') ? target : '',
        direction: 'out',
        command: 'NOTICE',
        nick: this.options.username,
        target,
        text,
        action: false,
      },
      `NOTICE ${target} :${text}`,
    );
  }

  private get sendIntervalMs(): number {
    return Math.max(0, this.options.sendIntervalMs ?? DEFAULT_SEND_INTERVAL_MS);
  }

  private enqueueMessage(wire: IrcWireMessage, line: string): Promise<void> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('IRC socket is not connected'));
    }
    const intervalMs = this.sendIntervalMs;
    const canSendNow =
      (intervalMs === 0 && this.sendQueue.length === 0) ||
      (this.sendQueue.length === 0 &&
        !this.sendTimer &&
        (this.lastMessageSentAt === null || Date.now() - this.lastMessageSentAt >= intervalMs));

    if (canSendNow) {
      try {
        this.writeMessage(wire, line);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(errorMessage(error)));
      }
    }

    return new Promise<void>((resolve, reject) => {
      this.sendQueue.push({ wire, line, resolve, reject });
      this.scheduleSendQueue();
    });
  }

  private writeMessage(wire: IrcWireMessage, line: string): void {
    wire.at = new Date().toISOString();
    this.observe(wire);
    this.send(line);
    this.lastMessageSentAt = Date.now();
  }

  private scheduleSendQueue(): void {
    if (this.sendTimer || this.sendQueue.length === 0) return;
    const intervalMs = this.sendIntervalMs;
    const elapsed =
      this.lastMessageSentAt === null ? intervalMs : Date.now() - this.lastMessageSentAt;
    const waitMs = Math.max(0, intervalMs - elapsed);
    this.sendTimer = setTimeout(() => {
      this.sendTimer = null;
      this.flushNextQueuedMessage();
    }, waitMs);
    this.sendTimer.unref?.();
  }

  private flushNextQueuedMessage(): void {
    const next = this.sendQueue.shift();
    if (!next) return;
    if (!this.socket || this.socket.destroyed) {
      const error = new Error('IRC socket is not connected');
      next.reject(error);
      this.clearSendQueue(error);
      return;
    }
    try {
      this.writeMessage(next.wire, next.line);
      next.resolve();
    } catch (error) {
      next.reject(error instanceof Error ? error : new Error(errorMessage(error)));
    }
    if (this.sendQueue.length > 0) {
      this.scheduleSendQueue();
    }
  }

  private clearSendQueue(error: Error): void {
    if (this.sendTimer) {
      clearTimeout(this.sendTimer);
      this.sendTimer = null;
    }
    this.lastMessageSentAt = null;
    if (this.sendQueue.length === 0) return;
    const pending = this.sendQueue.splice(0, this.sendQueue.length);
    for (const item of pending) {
      item.reject(error);
    }
  }

  send(line: string): void {
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      throw new Error('IRC socket is not connected');
    }
    const safe = line.replace(/[\r\n]+/g, ' ');
    socket.write(`${safe}\r\n`);
  }

  private destroy(): void {
    this.connected = false;
    this.clearHeartbeat();
    this.clearSendQueue(new Error('IRC socket is not connected'));
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners();
      socket.destroy();
    }
  }

  private clearHeartbeat(): void {
    if (this.pingTimer) {
      clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private schedulePing(): void {
    this.clearHeartbeat();
    const intervalMs = this.options.pingIntervalMs ?? 45_000;
    if (!this.connected || intervalMs <= 0) return;
    this.pingTimer = setTimeout(() => {
      this.pingTimer = null;
      if (!this.connected) return;
      try {
        this.send(`PING :osmaref-${Date.now()}`);
      } catch {
        this.handleHeartbeatTimeout();
        return;
      }
      const timeoutMs = this.options.pongTimeoutMs ?? 15_000;
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null;
        this.handleHeartbeatTimeout();
      }, timeoutMs);
      this.pongTimer.unref?.();
    }, intervalMs);
    this.pingTimer.unref?.();
  }

  private handleHeartbeatTimeout(): void {
    if (!this.connected) return;
    this.destroy();
    this.emit('disconnected', 'ping timeout');
  }

  private handleLine(line: string): void {
    const message = parseIrcLine(line);
    if (!message) return;

    if (this.connected) {
      this.schedulePing();
    }

    if (message.command === 'PING') {
      this.send(`PONG :${message.trailing ?? message.params[0] ?? ''}`);
      return;
    }

    if (message.command === 'PONG') {
      return;
    }

    if (message.command === '001') {
      this.connected = true;
      this.serverMessages.length = 0;
      this.lastServerError = null;
      this.schedulePing();
      this.emit('welcomed', this.options.username);
      this.emit('message', message);
      return;
    }

    if (message.command === 'ERROR') {
      this.lastServerError = message.trailing ?? 'IRC error';
      this.emit('error', new Error(this.lastServerError));
    }

    // Bancho answers a rejected login with plain MOTD numerics and then closes
    // the socket without a 001. Keep those lines so the UI can explain why.
    if (/^\d{3}$/.test(message.command)) {
      const text = (message.trailing ?? '').trim();
      if (text && /auth|password|login|banned|restrict|throttl|token|legacy-api/i.test(text)) {
        this.serverMessages.push(text);
        if (this.serverMessages.length > 8) this.serverMessages.shift();
      }
    } else if (message.command === 'NOTICE') {
      const text = (message.trailing ?? '').trim();
      if (text && /auth|password|login|banned|restrict|throttl|token/i.test(text)) {
        this.serverMessages.push(text);
      }
    }

    const privmsg = toPrivmsg(message);
    if (privmsg) {
      if (privmsg.target.startsWith('#')) {
        this.observe({
          at: new Date().toISOString(),
          channel: privmsg.target,
          direction: 'in',
          command: 'PRIVMSG',
          nick: privmsg.from,
          target: privmsg.target,
          text: privmsg.text,
          action: unwrapCtcpAction(privmsg.text) !== null,
        });
      }
      this.emit('privmsg', privmsg);
    }

    if (message.command === 'NOTICE' && message.nick) {
      const target = message.params[0] ?? '';
      if (target.startsWith('#')) {
        this.observe({
          at: new Date().toISOString(),
          channel: target,
          direction: 'in',
          command: 'NOTICE',
          nick: message.nick,
          target,
          text: message.trailing ?? '',
          action: false,
        });
      }
      this.emit('notice', {
        from: message.nick,
        target,
        text: message.trailing ?? '',
      });
    }

    this.emit('message', message);
  }

  /** Reports a message to the wire observer; failures there cannot block I/O. */
  private observe(message: IrcWireMessage): void {
    if (!message.channel) return;
    try {
      this.options.onWireMessage?.(message);
    } catch {
      // Observers only produce files; losing one line is not worth a crash.
    }
  }
}

export type { IrcMessage, Privmsg };

/**
 * Builds a human explanation for a pre-login disconnect.
 *
 * Bancho never sends 001 when the token is wrong; it prints MOTD numerics such
 * as "You are required to authenticate" and closes. Surfacing that line is the
 * difference between "connection closed" and an actionable error.
 */
export function formatIrcLoginFailure(
  messages: string[],
  lastError: string | null,
  fallback = 'IRC connection closed before login',
): string {
  const cleaned = messages
    .map((line) => line.replace(/^\s*[-–]\s*/, '').trim())
    .filter(Boolean);
  const serverText =
    lastError ?? (cleaned.slice(0, 2).join(' ').trim() || '');
  const hint =
    'Use the IRC password from https://osu.ppy.sh/home/account/edit#legacy-api (not your osu! account password).';

  if (!serverText) {
    return `${fallback}. ${hint}`;
  }
  if (/banned|restrict/i.test(serverText)) {
    return `Bancho refused the IRC login: ${serverText}`;
  }
  if (/throttl|too many|rate/i.test(serverText)) {
    return `Bancho throttled the IRC login: ${serverText}. Wait a moment and try again.`;
  }
  return `Bancho closed the IRC connection: ${serverText} ${hint}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}