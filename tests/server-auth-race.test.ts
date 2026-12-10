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
