import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopEvent, Settings } from '@osmaref/contracts';
import { DEFAULT_SETTINGS } from '@osmaref/contracts';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import type { SettingsStore } from '../apps/desktop/src/main/settings';

const mockState = vi.hoisted(() => {
  function splitVersion(raw: string): { core: number[]; pre: string[] } {
    const clean = raw.replace(/^v/, '');
    const dash = clean.indexOf('-');
    const coreText = dash >= 0 ? clean.slice(0, dash) : clean;
    const preText = dash >= 0 ? clean.slice(dash + 1) : '';
    return {
      core: coreText.split('.').map((part) => Number(part)),
      pre: preText ? preText.split('.') : [],
    };
  }
  class FakeSemVer {
    readonly version: string;
    constructor(version: string) {
      this.version = version.replace(/^v/, '');
    }
    compare(other: FakeSemVer): number {
      const a = splitVersion(this.version);
      const b = splitVersion(other.version);
      const len = Math.max(a.core.length, b.core.length);
      for (let i = 0; i < len; i += 1) {
        const left = a.core[i] ?? 0;
        const right = b.core[i] ?? 0;
        if (left !== right) return left > right ? 1 : -1;
      }
      if (a.pre.length === 0 && b.pre.length === 0) return 0;
      if (a.pre.length === 0) return 1;
      if (b.pre.length === 0) return -1;
      const preLen = Math.max(a.pre.length, b.pre.length);
      for (let i = 0; i < preLen; i += 1) {
        const left = a.pre[i];
        const right = b.pre[i];
        if (left === undefined) return -1;
        if (right === undefined) return 1;
        if (left === right) continue;
        const leftNum = /^\d+$/.test(left);
        const rightNum = /^\d+$/.test(right);
        if (leftNum && rightNum) return Number(left) > Number(right) ? 1 : -1;
        if (leftNum !== rightNum) return leftNum ? -1 : 1;
        return left > right ? 1 : -1;
      }
      return 0;
    }
  }
  return {
    FakeSemVer,
    emitter: null as EventEmitter | null,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    openExternal: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '0.8.0',
    getAppPath: () => '/tmp/osmaref',
  },
  shell: {
    openExternal: mockState.openExternal,
  },
}));

vi.mock('electron-updater', async () => {
  const { EventEmitter: MockEventEmitter } = await import('node:events');
  class FakeCancellationToken extends MockEventEmitter {
    cancelled = false;
    cancel = vi.fn(() => {
      this.cancelled = true;
      this.emit('cancel');
    });
    dispose = vi.fn(() => {
      this.removeAllListeners();
    });
  }
  const emitter = new MockEventEmitter();
  mockState.emitter = emitter;
  const autoUpdater = Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    forceDevUpdateConfig: false,
    channel: 'latest',
    allowPrerelease: false,
    currentVersion: new mockState.FakeSemVer('0.8.0'),
    logger: null,
    checkForUpdates: mockState.checkForUpdates,
    downloadUpdate: mockState.downloadUpdate,
    quitAndInstall: mockState.quitAndInstall,
    setFeedURL: mockState.setFeedURL,
  });
  return { autoUpdater, CancellationToken: FakeCancellationToken };
});

import { UpdateManager, type UpdateManagerOptions } from '../apps/desktop/src/main/update';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createManager(
  settingsOverride: Partial<Settings> = {},
  optionsOverride: UpdateManagerOptions = {},
  fetchImpl: typeof fetch = vi.fn(),
) {
  const events: DesktopEvent[] = [];
  const logger = {
    runtime: vi.fn(),
    diagnostic: vi.fn(),
  } as unknown as AppLogger;
  const settings = {
    get: () => ({ ...DEFAULT_SETTINGS, ...settingsOverride }),
  } as unknown as SettingsStore;
  const manager = new UpdateManager(
    logger,
    settings,
    (event) => events.push(event),
    fetchImpl,
    {
      supported: true,
      mode: 'auto',
      feedSource: null,
      currentVersion: '0.8.0',
      ...optionsOverride,
    },
  );
  return { manager, events, logger };
}

function makeAtomXml(entries: Array<{ tag: string; notes?: string }>): string {
  const body = entries
    .map(
      (entry) =>
        `<entry><link href="https://github.com/ApigeonAPE/osmaRef/releases/tag/${entry.tag}"/><content type="html">${entry.notes ?? ''}</content></entry>`,
    )
    .join('');
  return `<feed>${body}</feed>`;
}

function makeUpdate(version: string, size = 2048, notes = 'Release notes') {
  return {
    isUpdateAvailable: true,
    updateInfo: {
      version,
      files: [{ size }],
      releaseNotes: notes,
    },
  };
}

describe('UpdateManager', () => {
  beforeEach(() => {
    mockState.emitter?.removeAllListeners();
    mockState.checkForUpdates.mockReset();
    mockState.downloadUpdate.mockReset();
    mockState.quitAndInstall.mockReset();
    mockState.setFeedURL.mockReset();
    mockState.openExternal.mockReset();
  });

  it('tracks checking -> available and preserves state for late subscribers', async () => {
    const checkDeferred = createDeferred<ReturnType<typeof makeUpdate>>();
    mockState.checkForUpdates.mockReturnValueOnce(checkDeferred.promise);
    const { manager, events } = createManager();

    const checkPromise = manager.check();
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'checking',
      update: null,
      progress: null,
    });

    checkDeferred.resolve(makeUpdate('0.9.0', 4096, '<p>Notes</p>'));
    const result = await checkPromise;

    expect(result).toEqual({
      status: 'available',
      version: '0.9.0',
      size: 4096,
      notes: '<p>Notes</p>',
    });
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 4096, notes: '<p>Notes</p>' },
      progress: null,
    });
    expect(events.map((entry) => entry.type)).toEqual([
      'update_state',
      'update_state',
      'update_available',
    ]);
  });

  it('reuses an active download, emits lightweight progress, and blocks concurrent checks', async () => {
    mockState.checkForUpdates.mockResolvedValueOnce(makeUpdate('0.9.0', 1000, 'Notes'));
    const { manager, events } = createManager();
    await manager.check();
    events.length = 0;

    const downloadDeferred = createDeferred<void>();
    mockState.downloadUpdate.mockReturnValueOnce(downloadDeferred.promise);

    const first = manager.download();
    const second = manager.download();
    expect(mockState.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(manager.getState().status).toBe('downloading');
    expect(events.map((entry) => entry.type)).toEqual(['update_state']);

    await expect(manager.check()).rejects.toThrow('an update download is already running');

    mockState.emitter?.emit('download-progress', {
      percent: 42,
      transferred: 420,
      total: 1000,
      bytesPerSecond: 128,
    });
    expect(manager.getState().progress).toEqual({
      percent: 42,
      transferred: 420,
      total: 1000,
      bytesPerSecond: 128,
    });
    expect(events.map((entry) => entry.type)).toEqual(['update_state', 'update_progress']);

    mockState.emitter?.emit('update-downloaded');
    downloadDeferred.resolve();
    await Promise.all([first, second]);

    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'downloaded',
      update: { version: '0.9.0', size: 1000, notes: 'Notes' },
      progress: { percent: 100, transferred: 1000, total: 1000, bytesPerSecond: 0 },
    });
    expect(events.map((entry) => entry.type)).toEqual([
      'update_state',
      'update_progress',
      'update_state',
      'update_downloaded',
    ]);
  });

  it('recovers from download and check failures and clears update when none exists', async () => {
    mockState.checkForUpdates.mockResolvedValueOnce(makeUpdate('0.9.0', 2000, 'Notes'));
    const { manager } = createManager();
    await manager.check();

    mockState.downloadUpdate.mockRejectedValueOnce(new Error('network down'));
    await expect(manager.download()).rejects.toThrow('network down');
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 2000, notes: 'Notes' },
      progress: null,
    });

    mockState.checkForUpdates.mockRejectedValueOnce(new Error('timeout'));
    await expect(manager.check()).rejects.toThrow('timeout');
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 2000, notes: 'Notes' },
      progress: null,
    });

    mockState.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '0.8.0', files: [], releaseNotes: null },
    });
    expect(await manager.check()).toEqual({ status: 'none', version: '0.8.0' });
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'idle',
      update: null,
      progress: null,
    });
  });

  it('keeps downloaded status when re-checking matches the same version', async () => {
    mockState.checkForUpdates.mockResolvedValue(makeUpdate('0.9.0', 3000, 'Notes'));
    mockState.downloadUpdate.mockImplementationOnce(async () => {
      mockState.emitter?.emit('update-downloaded');
    });

    const { manager } = createManager();
    await manager.check();
    await manager.download();
    expect(manager.getState().status).toBe('downloaded');

    await manager.check();
    expect(manager.getState().status).toBe('downloaded');
    expect(manager.getState().progress).toEqual({
      percent: 100,
      transferred: 3000,
      total: 3000,
      bytesPerSecond: 0,
    });
  });

  it('cancels an active download without reporting an error and ignores late events', async () => {
    mockState.checkForUpdates.mockResolvedValueOnce(makeUpdate('0.9.0', 2000, 'Notes'));
    const { manager, events } = createManager();
    await manager.check();
    events.length = 0;

    let receivedToken: { cancelled: boolean; cancel: ReturnType<typeof vi.fn> } | null = null;
    const downloadDeferred = createDeferred<void>();
    mockState.downloadUpdate.mockImplementationOnce((token) => {
      receivedToken = token;
      return downloadDeferred.promise;
    });

    const downloadPromise = manager.download();
    expect(manager.getState().status).toBe('downloading');
    expect(receivedToken).not.toBeNull();

    manager.cancelDownload();
    expect(receivedToken!.cancel).toHaveBeenCalledTimes(1);
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 2000, notes: 'Notes' },
      progress: null,
    });

    mockState.emitter?.emit('download-progress', {
      percent: 55,
      transferred: 1100,
      total: 2000,
      bytesPerSecond: 500,
    });
    mockState.emitter?.emit('update-downloaded');
    expect(manager.getState()).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 2000, notes: 'Notes' },
      progress: null,
    });

    downloadDeferred.reject(new Error('cancelled'));
    await expect(downloadPromise).resolves.toBeUndefined();
    expect(events.some((entry) => entry.type === 'update_error')).toBe(false);
    expect(events.some((entry) => entry.type === 'update_progress')).toBe(false);
    expect(events.some((entry) => entry.type === 'update_downloaded')).toBe(false);
  });

  it('waits for cancelled download cleanup before starting a fresh download', async () => {
    mockState.checkForUpdates.mockResolvedValueOnce(makeUpdate('0.9.0', 2000, 'Notes'));
    const { manager } = createManager();
    await manager.check();

    const tokens: unknown[] = [];
    const firstDeferred = createDeferred<void>();
    const secondDeferred = createDeferred<void>();
    mockState.downloadUpdate
      .mockImplementationOnce((token) => {
        tokens.push(token);
        return firstDeferred.promise;
      })
      .mockImplementationOnce((token) => {
        tokens.push(token);
        return secondDeferred.promise;
      });

    const first = manager.download();
    manager.cancelDownload();

    const second = manager.download();
    await Promise.resolve();
    expect(mockState.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(manager.getState().status).toBe('downloading');

    firstDeferred.reject(new Error('cancelled'));
    await first;
    await vi.waitFor(() => {
      expect(mockState.downloadUpdate).toHaveBeenCalledTimes(2);
    });
    expect(tokens[1]).not.toBe(tokens[0]);

    mockState.emitter?.emit('update-downloaded');
    secondDeferred.resolve();
    await second;
    expect(manager.getState().status).toBe('downloaded');
  });

  describe('manual mode', () => {
    it('skips preview-only releases on release channel and returns decoded notes without autoUpdater calls', async () => {
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/releases.atom')) {
          return new Response(
            makeAtomXml([
              { tag: 'v0.10.0-preview', notes: '&lt;p&gt;Preview&lt;/p&gt;' },
              { tag: 'v0.9.0', notes: '&lt;p&gt;Stable &amp; ready&lt;/p&gt;' },
              { tag: 'v0.8.0', notes: '&lt;p&gt;Current&lt;/p&gt;' },
            ]),
            { status: 200 },
          );
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.10.0-preview/latest.yml')) {
          return new Response(null, { status: 404 });
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.9.0/latest.yml')) {
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;

      const { manager } = createManager(
        { updateChannel: 'release' },
        { mode: 'manual', feedSource: { owner: 'ApigeonAPE', repo: 'osmaRef' }, currentVersion: '0.8.0' },
        fetchMock,
      );

      const result = await manager.check();
      expect(result).toEqual({
        status: 'available',
        version: '0.9.0',
        size: 0,
        notes: '<p>Stable & ready</p>',
      });
      expect(manager.getState()).toEqual({
        supported: true,
        mode: 'manual',
        status: 'available',
        update: { version: '0.9.0', size: 0, notes: '<p>Stable & ready</p>' },
        progress: null,
      });
      expect(mockState.checkForUpdates).not.toHaveBeenCalled();
      expect(mockState.setFeedURL).not.toHaveBeenCalled();
    });

    it('supports preview channel and falls back to latest.yml for newer stable releases', async () => {
      const fetchPreview = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/releases.atom')) {
          return new Response(
            makeAtomXml([
              { tag: 'v0.9.0-preview', notes: '&lt;p&gt;Preview&lt;/p&gt;' },
              { tag: 'v0.8.0', notes: '&lt;p&gt;Stable&lt;/p&gt;' },
            ]),
            { status: 200 },
          );
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.9.0-preview/preview.yml')) {
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;

      const previewManager = createManager(
        { updateChannel: 'preview' },
        { mode: 'manual', feedSource: { owner: 'ApigeonAPE', repo: 'osmaRef' }, currentVersion: '0.8.0' },
        fetchPreview,
      ).manager;
      expect(await previewManager.check()).toEqual({
        status: 'available',
        version: '0.9.0-preview',
        size: 0,
        notes: '<p>Preview</p>',
      });

      const fetchFallback = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/releases.atom')) {
          return new Response(
            makeAtomXml([{ tag: 'v0.8.0', notes: '&lt;p&gt;Stable 0.8.0&lt;/p&gt;' }]),
            { status: 200 },
          );
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.8.0/preview.yml')) {
          return new Response(null, { status: 404 });
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.8.0/latest.yml')) {
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;

      const fallbackManager = createManager(
        { updateChannel: 'preview' },
        { mode: 'manual', feedSource: { owner: 'ApigeonAPE', repo: 'osmaRef' }, currentVersion: '0.8.0-preview' },
        fetchFallback,
      ).manager;
      expect(await fallbackManager.check()).toEqual({
        status: 'available',
        version: '0.8.0',
        size: 0,
        notes: '<p>Stable 0.8.0</p>',
      });
    });

    it('returns none without sending HEAD requests when current version is already latest', async () => {
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/releases.atom')) {
          return new Response(
            makeAtomXml([{ tag: 'v0.8.0' }, { tag: 'v0.7.0' }]),
            { status: 200 },
          );
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;

      const { manager } = createManager(
        { updateChannel: 'release' },
        { mode: 'manual', feedSource: { owner: 'ApigeonAPE', repo: 'osmaRef' }, currentVersion: '0.8.0' },
        fetchMock,
      );

      expect(await manager.check()).toEqual({ status: 'none', version: '0.8.0' });
      expect(manager.getState()).toEqual({
        supported: true,
        mode: 'manual',
        status: 'idle',
        update: null,
        progress: null,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('opens the matched release tag page on download (including previews) and falls back to latest when unchecked', async () => {
      const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/releases.atom')) {
          return new Response(
            makeAtomXml([{ tag: 'v0.10.0-preview' }, { tag: 'v0.9.0' }]),
            { status: 200 },
          );
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.10.0-preview/preview.yml')) {
          return new Response(null, { status: 200 });
        }
        if (init?.method === 'HEAD' && url.endsWith('/v0.9.0/latest.yml')) {
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;

      const defaultOpen = vi.fn().mockResolvedValue(undefined);
      const { manager: defaultManager } = createManager(
        { updateChannel: 'release' },
        { mode: 'manual', feedSource: undefined, currentVersion: '0.8.0', openExternal: defaultOpen },
        fetchMock,
      );
      await defaultManager.check();
      await defaultManager.download();
      expect(defaultOpen).toHaveBeenCalledWith(
        'https://github.com/ApigeonAPE/osmaRef/releases/tag/v0.9.0',
      );
      expect(defaultManager.getState().status).toBe('available');
      expect(mockState.downloadUpdate).not.toHaveBeenCalled();

      const previewOpen = vi.fn().mockResolvedValue(undefined);
      const { manager: previewManager } = createManager(
        { updateChannel: 'preview' },
        { mode: 'manual', feedSource: undefined, currentVersion: '0.8.0', openExternal: previewOpen },
        fetchMock,
      );
      await previewManager.check();
      await previewManager.download();
      expect(previewOpen).toHaveBeenCalledWith(
        'https://github.com/ApigeonAPE/osmaRef/releases/tag/v0.10.0-preview',
      );

      const customOpen = vi.fn().mockResolvedValue(undefined);
      const { manager: customManager } = createManager(
        { updateChannel: 'release' },
        {
          mode: 'manual',
          feedSource: { owner: 'custom-org', repo: 'custom-repo' },
          currentVersion: '0.8.0',
          openExternal: customOpen,
        },
        fetchMock,
      );
      await customManager.download();
      expect(customOpen).toHaveBeenCalledWith('https://github.com/custom-org/custom-repo/releases/latest');
    });

    it('refuses install in manual mode', () => {
      const { manager } = createManager({}, { mode: 'manual' });
      expect(() => manager.install()).toThrow('this build cannot install updates');
      expect(mockState.quitAndInstall).not.toHaveBeenCalled();
    });

    it('restores state and emits update_error when atom feed fails', async () => {
      const fetchMock = vi.fn(async () => new Response('boom', { status: 500 })) as typeof fetch;
      const { manager, events } = createManager(
        { updateChannel: 'release' },
        { mode: 'manual', feedSource: { owner: 'ApigeonAPE', repo: 'osmaRef' }, currentVersion: '0.8.0' },
        fetchMock,
      );

      await expect(manager.check()).rejects.toThrow('GitHub answered 500 for the release feed');
      expect(manager.getState()).toEqual({
        supported: true,
        mode: 'manual',
        status: 'idle',
        update: null,
        progress: null,
      });
      expect(events.some((entry) => entry.type === 'update_error')).toBe(true);
    });
  });
});
