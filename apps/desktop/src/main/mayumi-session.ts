import { BrowserWindow, session as electronSession } from 'electron';
import type { MayumiSessionStatus } from '@osmaref/contracts';

const BASE_URL = 'https://mayumi.xyz';
const PARTITION = 'persist:mayumi';
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const POLL_INTERVAL_MS = 750;

const signedOut = (): MayumiSessionStatus => ({
  authenticated: false,
  username: null,
  userId: null,
  expiresAt: null,
});

/**
 * Holds the Mayumi login cookie in its own Electron partition.
 *
 * Mayumi only accepts the `uuid` cookie; there is no token or API key. The
 * cookie lives in `persist:mayumi` so it survives restarts, and the uuid never
 * crosses into the renderer.
 */
export class MayumiSession {
  private loginTask: Promise<MayumiSessionStatus> | null = null;
  private statusCache: { value: MayumiSessionStatus; at: number } | null = null;
  private readonly statusTtlMs = 30_000;

  constructor(
    private readonly getParent: () => BrowserWindow | null,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private partition() {
    return electronSession.fromPartition(PARTITION);
  }

  /** Current uuid, or null when the user has not signed in. */
  async cookie(): Promise<string | null> {
    return (await this.readCookie())?.value ?? null;
  }

  async status(): Promise<MayumiSessionStatus> {
    if (this.statusCache && Date.now() - this.statusCache.at < this.statusTtlMs) {
      return this.statusCache.value;
    }
    const cookie = await this.readCookie();
    if (!cookie) {
      this.statusCache = null;
      return signedOut();
    }
    const value = await this.verify(cookie.value, cookie.expirationDate);
    this.statusCache = { value, at: Date.now() };
    return value;
  }

  async login(): Promise<MayumiSessionStatus> {
    if (this.loginTask) return this.loginTask;
    this.loginTask = this.openLoginWindow()
      .then((value) => {
        this.statusCache = { value, at: Date.now() };
        return value;
      })
      .finally(() => {
        this.loginTask = null;
      });
    return this.loginTask;
  }

  async logout(): Promise<MayumiSessionStatus> {
    const cookies = await this.partition().cookies.get({ url: BASE_URL, name: 'uuid' });
    await Promise.all(
      cookies.map((cookie) => this.partition().cookies.remove(BASE_URL, cookie.name)),
    );
    this.statusCache = null;
    return signedOut();
  }

  private async openLoginWindow(): Promise<MayumiSessionStatus> {
    const existing = await this.status();
    if (existing.authenticated) return existing;

    const parent = this.getParent();
    const win = new BrowserWindow({
      width: 520,
      height: 760,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      modal: false,
      show: false,
      autoHideMenuBar: true,
      title: 'Mayumi',
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.once('ready-to-show', () => win.show());
    let closed = false;
    win.on('closed', () => {
      closed = true;
    });

    try {
      await win.loadURL(BASE_URL).catch(() => undefined);
      const deadline = Date.now() + LOGIN_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (closed || win.isDestroyed()) return signedOut();
        const cookie = await this.readCookie();
        if (cookie) {
          win.close();
          return this.verify(cookie.value, cookie.expirationDate);
        }
        await delay(POLL_INTERVAL_MS);
      }
      return signedOut();
    } finally {
      if (!win.isDestroyed()) win.close();
    }
  }

  private async readCookie(): Promise<{
    value: string;
    expirationDate: number | null;
  } | null> {
    const cookies = await this.partition().cookies.get({ url: BASE_URL, name: 'uuid' });
    const cookie = cookies[0];
    if (!cookie?.value) return null;
    return { value: cookie.value, expirationDate: cookie.expirationDate ?? null };
  }

  private async verify(
    uuid: string,
    expirationDate: number | null,
  ): Promise<MayumiSessionStatus> {
    const expiresAt = expirationDate ? new Date(expirationDate * 1000).toISOString() : null;
    try {
      const response = await this.fetchImpl(`${BASE_URL}/api/me`, {
        headers: { Cookie: `uuid=${uuid}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403) {
        await this.partition().cookies.remove(BASE_URL, 'uuid');
        return signedOut();
      }
      if (!response.ok) {
        return { authenticated: true, username: null, userId: null, expiresAt };
      }
      const body = (await response.json()) as { name?: string; uid?: number };
      return {
        authenticated: true,
        username: typeof body.name === 'string' ? body.name : null,
        userId: typeof body.uid === 'number' ? body.uid : null,
        expiresAt,
      };
    } catch {
      return { authenticated: true, username: null, userId: null, expiresAt };
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
