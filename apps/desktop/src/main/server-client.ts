import { randomBytes } from 'node:crypto';
import { shell } from 'electron';
import type { LogLevel, LogScope, ServerStatus, Settings } from '@osmaref/contracts';
import { OsuApiClient } from '@osmaref/adapters';
import type { OAuthTokenSet } from './token-vault';
import { formatErrorDetails } from './logger';

export interface ServerClientDeps {
  getSettings: () => Settings;
  getTokens: () => OAuthTokenSet | null;
  setTokens: (tokens: OAuthTokenSet | null) => Promise<void> | void;
  /** Connection-only diagnostics; never persisted. */
  onDiagnostic?: (level: LogLevel, scope: LogScope, message: string, details?: string) => void;
  fetchImpl?: typeof fetch;
}

interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

class ServerRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'ServerRequestError';
  }
}

/**
 * Client for the companion server.
 *
 * The server only performs the OAuth code exchange and token refreshes (both
 * need the client secret). It returns the token set once; afterwards all
 * osu!web calls happen locally through {@link OsuApiClient}.
 */
const PROFILE_REFRESH_COOLDOWN_MS = 60_000;

export class ServerClient {
  private readonly deps: ServerClientDeps;
  private loginAbort: AbortController | null = null;
  private loginTask: Promise<ServerStatus> | null = null;
  private authRevision = 0;
  private refreshTask: Promise<string> | null = null;
  private profileTask: Promise<boolean> | null = null;
  private tokenWriteChain: Promise<void> = Promise.resolve();
  private lastProfileSyncAt = 0;
  readonly osu: OsuApiClient;

  constructor(deps: ServerClientDeps) {
    this.deps = deps;
    this.osu = new OsuApiClient({
      getAccessToken: () => this.accessToken(),
      onRequestError: (path, message) => this.diag('warn', 'osu', `${path}: ${message}`),
      fetchImpl: deps.fetchImpl,
    });
  }

  get baseUrl(): string {
    return this.deps.getSettings().serverBaseUrl;
  }

  /** Concurrent clicks share one browser login instead of polling twice. */
  login(): Promise<ServerStatus> {
    if (this.loginTask) return this.loginTask;
    this.loginTask = this.runLogin()
      .then((status) => {
        this.diag('info', 'auth', `signed in as ${status.username ?? 'unknown'}`);
        return status;
      })
      .catch((error: unknown) => {
        this.diag('warn', 'auth', `login failed: ${errorMessage(error)}`, errorDetails(error));
        throw error;
      })
      .finally(() => {
        this.loginTask = null;
      });
    return this.loginTask;
  }

  private async runLogin(): Promise<ServerStatus> {
    const revision = this.authRevision;
    const controller = new AbortController();
    this.loginAbort = controller;
    const attemptId = randomBytes(18).toString('base64url');
    const attemptSecret = randomBytes(48).toString('base64url');
    this.diag('info', 'auth', `login started at ${this.baseUrl}`);

    try {
      const started = await this.request<{ authorizeUrl: string; expiresAt: string }>(
        '/auth/osu/start',
        {
          method: 'POST',
          body: { attemptId, attemptSecret },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        },
      );

      if (controller.signal.aborted || revision !== this.authRevision) {
        throw new Error('login cancelled');
      }
      await shell.openExternal(started.authorizeUrl);
      const deadline = Date.now() + 10 * 60 * 1000;

      while (Date.now() < deadline) {
        if (controller.signal.aborted) throw new Error('login cancelled');
        const poll = await this.request<
          | { status: 'pending' }
          | {
              status: 'complete';
              accessToken: string;
              refreshToken: string;
              expiresAt: string;
              user: { userId: number; username: string };
            }
          | { status: 'expired' | 'unknown' }
          | { status: 'error'; message: string }
        >('/auth/desktop/poll', {
          method: 'POST',
          body: { attemptId, attemptSecret },
          signal: controller.signal,
        });

        if (poll.status === 'complete') {
          const tokens: OAuthTokenSet = {
            accessToken: poll.accessToken,
            refreshToken: poll.refreshToken,
            expiresAt: Date.parse(poll.expiresAt),
            userId: poll.user.userId,
            username: poll.user.username,
          };
          if (controller.signal.aborted || revision !== this.authRevision) {
            throw new Error('login cancelled');
          }
          const signedInRevision = ++this.authRevision;
          this.refreshTask = null;
          this.profileTask = null;
          this.lastProfileSyncAt = 0;
          await this.deps.setTokens(tokens);
          return signedInRevision === this.authRevision ? this.toStatus(tokens) : this.anonymous();
        }
        if (poll.status === 'expired' || poll.status === 'unknown') {
          throw new Error('the login attempt expired; try again');
        }
        if (poll.status === 'error') {
          throw new Error(poll.message);
        }
        await delay(1500);
      }
      throw new Error('login timed out');
    } finally {
      if (this.loginAbort === controller) this.loginAbort = null;
    }
  }

  cancelLogin(): void {
    this.loginAbort?.abort();
    this.loginAbort = null;
  }

  async status(): Promise<ServerStatus> {
    const revision = this.authRevision;
    let tokens = this.deps.getTokens();
    if (!tokens) return this.anonymous();
    if (tokens.expiresAt - Date.now() <= 60_000) {
      try {
        await this.refresh();
        tokens = this.deps.getTokens();
      } catch (error) {
        this.diag('warn', 'auth', `token refresh failed: ${errorMessage(error)}`, errorDetails(error));
        if (revision !== this.authRevision) {
          const current = this.deps.getTokens();
          return current ? this.toStatus(current) : this.anonymous();
        }
        const authFailure =
          error instanceof ServerRequestError &&
          (error.code === 'invalid_refresh' ||
            error.code === 'reauth_required' ||
            (error.status === 401 && error.code === null));
        if (authFailure) return this.anonymous();
        // A network failure or server outage says nothing about the stored
        // credentials. Keep reporting the last known account instead of
        // silently signing the user out.
        const current = this.deps.getTokens() ?? tokens;
        return current ? this.toStatus(current) : this.anonymous();
      }
    }
    return tokens ? this.toStatus(tokens) : this.anonymous();
  }

  async logout(): Promise<ServerStatus> {
    this.authRevision += 1;
    this.cancelLogin();
    this.refreshTask = null;
    this.profileTask = null;
    this.lastProfileSyncAt = 0;
    await this.deps.setTokens(null);
    return this.anonymous();
  }

  /**
   * Refreshes the signed-in account's username and versioned avatar URL from
   * osu! `/me`. Returns true only when stored profile fields changed.
   */
  refreshProfile(options?: { force?: boolean }): Promise<boolean> {
    if (!this.deps.getTokens()) return Promise.resolve(false);
    if (
      !options?.force &&
      this.lastProfileSyncAt > 0 &&
      Date.now() - this.lastProfileSyncAt < PROFILE_REFRESH_COOLDOWN_MS
    ) {
      return Promise.resolve(false);
    }
    if (this.profileTask) return this.profileTask;

    const revision = this.authRevision;
    const task = (async () => {
      try {
        const me = await this.osu.me();
        if (revision !== this.authRevision) return false;
        return await this.updateTokens(revision, (current) => {
          if (!current || !Number.isSafeInteger(me.userId) || current.userId !== me.userId) {
            return null;
          }
          this.lastProfileSyncAt = Date.now();
          const nextUsername = me.username.trim() || current.username;
          const nextAvatarUrl = normalizeAvatarUrl(me.avatarUrl);
          const prevAvatarUrl = normalizeAvatarUrl(current.avatarUrl);
          if (current.username === nextUsername && prevAvatarUrl === nextAvatarUrl) {
            return null;
          }
          return {
            ...current,
            username: nextUsername,
            avatarUrl: nextAvatarUrl,
          };
        });
      } catch (error) {
        this.diag(
          'warn',
          'auth',
          `profile refresh failed: ${errorMessage(error)}`,
          errorDetails(error),
        );
        return false;
      }
    })().finally(() => {
      if (this.profileTask === task) this.profileTask = null;
    });
    this.profileTask = task;
    return task;
  }

  /** Returns a valid access token, refreshing it through the server if needed. */
  async accessToken(): Promise<string> {
    const tokens = this.deps.getTokens();
    if (!tokens) throw new Error('sign in with osu! first');
    if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    return this.refresh();
  }

  async lookupUser(userId: number): Promise<{ userId: number; username: string }> {
    return this.osu.getUser(userId);
  }

  async lookupUserByName(username: string): Promise<{ userId: number; username: string }> {
    return this.osu.getUserByName(username);
  }

  private updateTokens(
    expectedRevision: number,
    buildNext: (current: OAuthTokenSet | null) => OAuthTokenSet | null,
  ): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      if (expectedRevision !== this.authRevision) return false;
      const current = this.deps.getTokens();
      const next = buildNext(current);
      if (!next) return false;
      if (expectedRevision !== this.authRevision) return false;
      await this.deps.setTokens(next);
      return expectedRevision === this.authRevision;
    };
    const task = this.tokenWriteChain.then(run, run);
    this.tokenWriteChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private refresh(): Promise<string> {
    if (this.refreshTask) return this.refreshTask;
    const tokens = this.deps.getTokens();
    if (!tokens) return Promise.reject(new Error('sign in with osu! first'));

    const revision = this.authRevision;
    const task = (async () => {
      const payload = await this.request<TokenResponse>('/auth/osu/refresh', {
        method: 'POST',
        body: { refreshToken: tokens.refreshToken },
      });
      if (revision !== this.authRevision) throw new Error('login session changed');
      const expiresAt = Date.parse(payload.expiresAt);
      let accessToken: string | null = null;
      const saved = await this.updateTokens(revision, (current) => {
        const base = current ?? tokens;
        const next: OAuthTokenSet = {
          accessToken: payload.accessToken,
          refreshToken: payload.refreshToken,
          expiresAt,
          userId: base.userId,
          username: base.username,
          avatarUrl: normalizeAvatarUrl(base.avatarUrl),
        };
        accessToken = next.accessToken;
        return next;
      });
      if (!saved || !accessToken || revision !== this.authRevision) {
        throw new Error('login session changed');
      }
      return accessToken;
    })().finally(() => {
      if (this.refreshTask === task) this.refreshTask = null;
    });
    this.refreshTask = task;
    return task;
  }

  private toStatus(tokens: OAuthTokenSet): ServerStatus {
    return {
      baseUrl: this.baseUrl,
      authenticated: true,
      username: tokens.username,
      userId: tokens.userId,
      avatarUrl: normalizeAvatarUrl(tokens.avatarUrl),
      expiresAt: new Date(tokens.expiresAt).toISOString(),
    };
  }

  private anonymous(): ServerStatus {
    return {
      baseUrl: this.baseUrl,
      authenticated: false,
      username: null,
      userId: null,
      avatarUrl: null,
      expiresAt: null,
    };
  }

  private async request<T>(
    path: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    const url = `${this.baseUrl}${path}`;
    const send = this.deps.fetchImpl ?? fetch;
    const response = await send(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal ?? AbortSignal.timeout(15_000),
    }).catch((error: unknown) => {
      this.diag(
        'warn',
        'server',
        `${options.method ?? 'GET'} ${url}: ${errorMessage(error)}`,
        formatErrorDetails(error),
      );
      // A cancelled or timed-out request keeps its own identity; a failed
      // connection is reported in words instead of undici's `fetch failed`.
      const name = error instanceof Error ? error.name : '';
      if (name === 'AbortError' || name === 'TimeoutError') throw error;
      throw new Error('cannot reach the companion server', { cause: error });
    });

    const text = await response.text();
    if (text.length > 4 * 1024 * 1024) {
      throw new Error('server response is too large');
    }
    const payload = text ? (JSON.parse(text) as unknown) : null;
    if (!response.ok) {
      const error = (payload as { error?: { message?: string; code?: string } } | null)?.error;
      const message = error?.message ?? `server request failed (${response.status})`;
      this.diag('warn', 'server', `${options.method ?? 'GET'} ${url}: ${response.status} ${message}`);
      throw new ServerRequestError(message, response.status, error?.code ?? null);
    }
    return payload as T;
  }

  private diag(level: LogLevel, scope: LogScope, message: string, details?: string): void {
    this.deps.onDiagnostic?.(level, scope, message, details);
  }
}

function normalizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorDetails(error: unknown): string | undefined {
  return formatErrorDetails(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}