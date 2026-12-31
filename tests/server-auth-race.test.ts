import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@osmaref/contracts';
import { ServerClient } from '../apps/desktop/src/main/server-client';
import { TokenVault, type OAuthTokenSet } from '../apps/desktop/src/main/token-vault';

const { encrypt, openExternal } = vi.hoisted(() => ({
  encrypt: vi.fn<(value: string) => Promise<Buffer>>(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
}));
vi.mock('electron', () => ({
  shell: { openExternal },
  safeStorage: { isAsyncEncryptionAvailable: async () => true, encryptStringAsync: encrypt },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  openExternal.mockReset();
});

const expiredTokens: OAuthTokenSet = {
  accessToken: 'expired',
  refreshToken: 'refresh',
  expiresAt: 0,
  userId: 1,
  username: 'referee',
};

it('keeps the user signed out when an earlier refresh response arrives', async () => {
  let tokens: OAuthTokenSet | null = expiredTokens;
  let resolveResponse!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { resolveResponse = resolve; });
  vi.stubGlobal('fetch', vi.fn(() => response));
  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens: (value) => { tokens = value; },
  });

  const pending = client.status();
  await client.logout();
  resolveResponse(Response.json({
    accessToken: 'new-access',
    refreshToken: 'new-refresh',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  }));

  expect((await pending).authenticated).toBe(false);
  expect(tokens).toBeNull();
});

it('does not recreate the token file after logout during encryption', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'osmaref-vault-test-'));
  try {
    const vault = new TokenVault(directory);
    let encryptionStarted!: () => void;
    let resolveEncryption!: (buffer: Buffer) => void;
    const started = new Promise<void>((resolve) => { encryptionStarted = resolve; });
    const result = new Promise<Buffer>((resolve) => { resolveEncryption = resolve; });
    encrypt.mockImplementationOnce(() => {
      encryptionStarted();
      return result;
    });

    const pending = vault.set(expiredTokens);
    await started;
    await vault.set(null);
    resolveEncryption(Buffer.from('sealed'));
    await pending;

    expect(vault.get()).toBeNull();
    expect(existsSync(join(directory, 'osu-tokens.bin'))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('cancels login requested before /auth/osu/start resolves', async () => {
  let resolveStart!: (response: Response) => void;
  const startResponse = new Promise<Response>((resolve) => { resolveStart = resolve; });
  vi.stubGlobal('fetch', vi.fn(() => startResponse));
  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => null,
    setTokens: () => undefined,
  });

  const pending = client.login();
  client.cancelLogin();
  resolveStart(Response.json({
    authorizeUrl: 'https://osu.ppy.sh/oauth/authorize',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  }));

  await expect(pending).rejects.toThrow('login cancelled');
  expect(openExternal).not.toHaveBeenCalled();
});

it('refreshes avatarUrl and username, skips unchanged writes, and respects cooldown', async () => {
  let tokens: OAuthTokenSet | null = {
    accessToken: 'valid',
    refreshToken: 'refresh',
    expiresAt: Date.now() + 300_000,
    userId: 42,
    username: 'old-name',
  };
  const setTokens = vi.fn((value: OAuthTokenSet | null) => { tokens = value; });
  let avatarUrl = 'https://a.ppy.sh/42?100.jpeg';
  let username = 'new-name';
  const fetchMock = vi.fn(async () =>
    Response.json({ id: 42, username, avatar_url: avatarUrl }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens,
  });

  await expect(client.refreshProfile()).resolves.toBe(true);
  expect(setTokens).toHaveBeenCalledTimes(1);
  expect(tokens?.avatarUrl).toBe('https://a.ppy.sh/42?100.jpeg');
  expect(tokens?.username).toBe('new-name');
  expect((await client.status()).avatarUrl).toBe('https://a.ppy.sh/42?100.jpeg');

  avatarUrl = 'https://a.ppy.sh/42?200.jpeg';
  await expect(client.refreshProfile()).resolves.toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await expect(client.refreshProfile({ force: true })).resolves.toBe(true);
  expect(setTokens).toHaveBeenCalledTimes(2);
  expect(tokens?.avatarUrl).toBe('https://a.ppy.sh/42?200.jpeg');

  username = 'new-name';
  await expect(client.refreshProfile({ force: true })).resolves.toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(setTokens).toHaveBeenCalledTimes(2);
});

it('ignores late /me response after logout', async () => {
  let tokens: OAuthTokenSet | null = {
    accessToken: 'valid',
    refreshToken: 'refresh',
    expiresAt: Date.now() + 300_000,
    userId: 42,
    username: 'referee',
  };
  let resolveMe!: (response: Response) => void;
  const meResponse = new Promise<Response>((resolve) => { resolveMe = resolve; });
  vi.stubGlobal('fetch', vi.fn(() => meResponse));
  const setTokens = vi.fn((value: OAuthTokenSet | null) => { tokens = value; });
  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens,
  });

  const pending = client.refreshProfile();
  await client.logout();
  resolveMe(Response.json({
    id: 42,
    username: 'renamed',
    avatar_url: 'https://a.ppy.sh/42?999.jpeg',
  }));

  await expect(pending).resolves.toBe(false);
  expect(tokens).toBeNull();
  expect(setTokens).toHaveBeenCalledTimes(1);
});

it('preserves avatarUrl on token refresh and merges /me onto refreshed tokens', async () => {
  let tokens: OAuthTokenSet | null = {
    ...expiredTokens,
    userId: 42,
    avatarUrl: 'https://a.ppy.sh/42?100.jpeg',
  };
  const setTokens = vi.fn((value: OAuthTokenSet | null) => { tokens = value; });
  const fetchMock = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.endsWith('/auth/osu/refresh')) {
      return Response.json({
        accessToken: 'fresh-access',
        refreshToken: 'fresh-refresh',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      });
    }
    return Response.json({
      id: 42,
      username: 'referee',
      avatar_url: 'https://a.ppy.sh/42?300.jpeg',
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens,
  });

  await expect(client.refreshProfile()).resolves.toBe(true);
  expect(tokens).toMatchObject({
    accessToken: 'fresh-access',
    refreshToken: 'fresh-refresh',
    avatarUrl: 'https://a.ppy.sh/42?300.jpeg',
  });
  expect(setTokens).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      accessToken: 'fresh-access',
      avatarUrl: 'https://a.ppy.sh/42?100.jpeg',
    }),
  );
});

it('does not overwrite concurrent profile updates when token refresh finishes later', async () => {
  let tokens: OAuthTokenSet | null = {
    accessToken: 'expiring-access',
    refreshToken: 'old-refresh',
    expiresAt: Date.now() + 30_000,
    userId: 42,
    username: 'old-name',
    avatarUrl: 'https://a.ppy.sh/42?100.jpeg',
  };
  let resolveRefresh!: (response: Response) => void;
  const refreshResponse = new Promise<Response>((resolve) => { resolveRefresh = resolve; });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: Parameters<typeof fetch>[0]) => {
      if (String(input).endsWith('/auth/osu/refresh')) return refreshResponse;
      return Promise.resolve(
        Response.json({
          id: 42,
          username: 'new-name',
          avatar_url: 'https://a.ppy.sh/42?500.jpeg',
        }),
      );
    }),
  );

  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens: (value) => { tokens = value; },
  });

  // Start token refresh first so its request is in flight.
  const refreshPending = client.accessToken();
  // Simulate a profile update arriving while refresh is still in flight.
  tokens = {
    ...tokens,
    expiresAt: Date.now() + 300_000,
  };
  await expect(client.refreshProfile({ force: true })).resolves.toBe(true);
  expect(tokens?.username).toBe('new-name');
  expect(tokens?.avatarUrl).toBe('https://a.ppy.sh/42?500.jpeg');

  resolveRefresh(
    Response.json({
      accessToken: 'fresh-access',
      refreshToken: 'fresh-refresh',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }),
  );
  await expect(refreshPending).resolves.toBe('fresh-access');
  expect(tokens).toMatchObject({
    accessToken: 'fresh-access',
    refreshToken: 'fresh-refresh',
    username: 'new-name',
    avatarUrl: 'https://a.ppy.sh/42?500.jpeg',
  });
});

it('does not overwrite refreshed tokens when profile sync finishes its write later', async () => {
  let tokens: OAuthTokenSet | null = {
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    expiresAt: Date.now() + 300_000,
    userId: 42,
    username: 'old-name',
    avatarUrl: null,
  };
  let resolveMe!: (response: Response) => void;
  const meResponse = new Promise<Response>((resolve) => { resolveMe = resolve; });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: Parameters<typeof fetch>[0]) => {
      if (String(input).endsWith('/auth/osu/refresh')) {
        return Promise.resolve(
          Response.json({
            accessToken: 'fresh-access',
            refreshToken: 'fresh-refresh',
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          }),
        );
      }
      return meResponse;
    }),
  );

  const client = new ServerClient({
    getSettings: () => DEFAULT_SETTINGS,
    getTokens: () => tokens,
    setTokens: async (value) => {
      await Promise.resolve();
      tokens = value;
    },
  });

  const profilePending = client.refreshProfile({ force: true });
  // Expire current token and refresh while /me is still pending.
  tokens = { ...tokens, expiresAt: 0 };
  await expect(client.accessToken()).resolves.toBe('fresh-access');

  resolveMe(
    Response.json({
      id: 42,
      username: 'new-name',
      avatar_url: 'https://a.ppy.sh/42?777.jpeg',
    }),
  );
  await expect(profilePending).resolves.toBe(true);
  expect(tokens).toMatchObject({
    accessToken: 'fresh-access',
    refreshToken: 'fresh-refresh',
    username: 'new-name',
    avatarUrl: 'https://a.ppy.sh/42?777.jpeg',
  });
});
