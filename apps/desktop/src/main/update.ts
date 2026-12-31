import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, shell } from 'electron';
import { autoUpdater, CancellationToken, type UpdateInfo } from 'electron-updater';
import type {
  AvailableUpdate,
  DesktopEvent,
  UpdateCheckResult,
  UpdateMode,
  UpdateProgress,
  UpdateState,
} from '@osmaref/contracts';
import type { AppLogger } from './logger';
import type { SettingsStore } from './settings';

/**
 * Only the Windows NSIS installer ships `resources/app-update.yml`. Builds
 * without it (portable zip, macOS dmg, plain dev) still check for updates
 * against the GitHub release feed and open the latest release page on download.
 *
 * `npm run dev:install` makes a development build behave like the installed
 * NSIS app: the updater reads `dev-app-update.yml` and the running version is
 * reported as 0.0.0, so any published release is offered as an update.
 */
const isWindows = process.platform === 'win32';
export const devInstall = isWindows && !app.isPackaged && process.env.OSMAREF_DEV_INSTALL === '1';

export const autoUpdateSupported =
  isWindows && ((app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))) || devInstall);

export const updatesSupported = true;

const NO_RELEASE_ERROR_CODES = new Set([
  'ERR_UPDATER_NO_PUBLISHED_VERSIONS',
  'ERR_UPDATER_LATEST_VERSION_NOT_FOUND',
]);

function isNoReleaseError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && NO_RELEASE_ERROR_CODES.has(code);
}

/**
 * Updater errors carry feed URLs, response headers and stack traces. The UI gets
 * one readable line; the full text still goes to the runtime log.
 */
function friendlyUpdateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const line =
    message
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0) ?? message;
  return line.length > 240 ? `${line.slice(0, 237)}…` : line;
}

function releaseNotes(info: UpdateInfo): string | null {
  const notes = info.releaseNotes;
  if (typeof notes === 'string') {
    const trimmed = notes.trim();
    return trimmed ? trimmed.slice(0, 4000) : null;
  }
  if (Array.isArray(notes)) {
    const text = notes
      .map((entry) => `${entry.version ? `## ${entry.version}\n` : ''}${entry.note ?? ''}`)
      .join('\n\n')
      .trim();
    return text ? text.slice(0, 4000) : null;
  }
  return null;
}

type UpdaterChannel = 'release' | 'preview';
type RunningSemVer = typeof autoUpdater.currentVersion;

/**
 * `semver` ships no typings in this repo, so reuse the constructor of the
 * instance the updater already holds instead of importing the package.
 */
const SemVerCtor = autoUpdater.currentVersion.constructor as new (
  version: string,
) => RunningSemVer;

interface AtomRelease {
  tag: string;
  notes: string | null;
}

interface FeedSource {
  owner: string;
  repo: string;
}

const DEFAULT_FEED_SOURCE: FeedSource = { owner: 'ApigeonAPE', repo: 'osmaRef' };
const RELEASE_CACHE_TTL = 10 * 60 * 1000;

function latestReleaseUrl(source: FeedSource): string {
  return `https://github.com/${source.owner}/${source.repo}/releases/latest`;
}

function releaseTagUrl(source: FeedSource, tag: string): string {
  return `https://github.com/${source.owner}/${source.repo}/releases/tag/${encodeURIComponent(tag)}`;
}

/**
 * The updater feed is a GitHub release directory, so the owner and repo are
 * already part of the packaged config. Reading them keeps this in sync when
 * the repository moves instead of hardcoding it here.
 */
function readFeedSource(): FeedSource | null {
  if (!devInstall && !process.resourcesPath) return null;
  const configPath = devInstall
    ? join(app.getAppPath(), 'dev-app-update.yml')
    : join(process.resourcesPath, 'app-update.yml');
  try {
    const text = readFileSync(configPath, 'utf8');
    const owner = /^owner:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)?.[1];
    const repo = /^repo:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)?.[1];
    return owner && repo ? { owner, repo } : null;
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  quot: '"',
  amp: '&',
  apos: "'",
  '#39': "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#[0-9]+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function downloadBase(source: FeedSource, tag: string): string {
  return `https://github.com/${source.owner}/${source.repo}/releases/download/${tag}`;
}

/**
 * The atom feed is a web page, so it needs no token and spends none of the 60
 * requests per hour the REST API allows. Entries arrive newest first and carry
 * the release notes as escaped HTML, which is what the update dialog renders.
 */
async function fetchAtomReleases(
  source: FeedSource,
  fetchImpl: typeof fetch = fetch,
): Promise<AtomRelease[]> {
  const response = await fetchWithTimeout(
    `https://github.com/${source.owner}/${source.repo}/releases.atom`,
    { headers: { 'user-agent': 'osmaRef-updater' } },
    fetchImpl,
  );
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the release feed`);
  const xml = await response.text();
  const releases: AtomRelease[] = [];
  for (const entry of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const body = entry[1] ?? '';
    const tag = /href="[^"]*\/releases\/tag\/([^"]+)"/.exec(body)?.[1];
    if (!tag) continue;
    const rawNotes = /<content[^>]*>([\s\S]*?)<\/content>/.exec(body)?.[1] ?? '';
    const notes = decodeEntities(rawNotes).trim();
    releases.push({ tag, notes: notes ? notes.slice(0, 4000) : null });
  }
  if (releases.length === 0) throw new Error('GitHub returned an empty release feed');
  return releases;
}

function versionOf(tag: string): RunningSemVer | null {
  try {
    return new SemVerCtor(tag.replace(/^v/, ''));
  } catch {
    return null;
  }
}

/** Newest first. Tags the updater cannot parse are dropped. */
function byVersionDescending(
  releases: AtomRelease[],
): Array<{ release: AtomRelease; version: RunningSemVer }> {
  const parsed: Array<{ release: AtomRelease; version: RunningSemVer }> = [];
  for (const release of releases) {
    const version = versionOf(release.tag);
    if (version) parsed.push({ release, version });
  }
  return parsed.sort((a, b) => b.version.compare(a.version));
}

/**
 * Which channel file a release published is decided by existence, not by the
 * tag suffix: a preview build has `preview.yml`, a stable build has
 * `latest.yml`. The stable channel only accepts releases with `latest.yml`,
 * which is the same rule the packager used when publishing.
 */
async function channelFileAt(
  source: FeedSource,
  tag: string,
  channel: UpdaterChannel,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const base = downloadBase(source, tag);
  const order = channel === 'preview' ? ['preview.yml', 'latest.yml'] : ['latest.yml'];
  for (const name of order) {
    const response = await fetchWithTimeout(`${base}/${name}`, { method: 'HEAD' }, fetchImpl);
    if (response.ok) return name;
  }
  return null;
}

export interface UpdateManagerOptions {
  supported?: boolean;
  mode?: UpdateMode;
  feedSource?: FeedSource | null;
  currentVersion?: string;
  openExternal?: (url: string) => Promise<void>;
}

export class UpdateManager {
  private readonly supported: boolean;
  private readonly mode: UpdateMode;
  private readonly feedSourceOverride?: FeedSource | null;
  private readonly versionOverride?: string;
  private readonly openExternal: (url: string) => Promise<void>;
  private releasesCache: { key: string; expiresAt: number; releases: AtomRelease[] } | null = null;
  private busy = false;
  private suppressAnnounce = false;
  private state: UpdateState;
  private availableReleaseTag: string | null = null;
  private downloadTask: Promise<void> | null = null;
  private downloadToken: CancellationToken | null = null;
  private pendingDownloadCleanup: Promise<void> | null = null;
  /** De-duplicates an error that arrives both as an event and as a rejection. */
  private lastError: { message: string; at: number } | null = null;
  /**
   * Set once the feed points at a specific release. After that the packaged
   * github provider is gone, so a failed release list is a real error rather
   * than a reason to fall back to a feed that no longer exists.
   */
  private feedOverridden = false;

  constructor(
    private readonly logger: AppLogger,
    private readonly settings: SettingsStore,
    private readonly emit: (event: DesktopEvent) => void,
    private readonly fetchImpl: typeof fetch = fetch,
    options: UpdateManagerOptions = {},
  ) {
    this.supported = options.supported ?? updatesSupported;
    this.mode = options.mode ?? (autoUpdateSupported ? 'auto' : 'manual');
    this.feedSourceOverride = options.feedSource;
    this.versionOverride = options.currentVersion;
    this.openExternal = options.openExternal ?? ((url) => shell.openExternal(url));
    this.state = {
      supported: this.supported,
      mode: this.mode,
      status: 'idle',
      update: null,
      progress: null,
    };

    if (this.mode === 'auto') {
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      if (devInstall) {
        autoUpdater.forceDevUpdateConfig = true;
        // Electron's app.getVersion() cannot be overridden, but the updater keeps
        // its own copy of the running version. Lowering it makes the published
        // release look newer than this build.
        (autoUpdater as { currentVersion: RunningSemVer }).currentVersion = new SemVerCtor('0.0.0');
        this.logger.runtime('info', 'update', 'dev install mode: current version is 0.0.0');
      }
      autoUpdater.logger = {
        info: (message?: unknown) => this.logger.runtime('info', 'update', String(message ?? '')),
        warn: (message?: unknown) => this.logger.runtime('warn', 'update', String(message ?? '')),
        error: (message?: unknown) => this.logger.runtime('error', 'update', String(message ?? '')),
        debug: (message?: unknown) =>
          this.logger.diagnostic('debug', 'update', String(message ?? '')),
      };

      autoUpdater.on('update-available', (info) => {
        this.logger.runtime('info', 'update', `update ${info.version} is available`);
        // check() announces the selected release itself.
        if (this.suppressAnnounce) return;
        this.announce(info, null);
      });
      autoUpdater.on('download-progress', (progress) => {
        if (!this.downloadToken || this.downloadToken.cancelled) return;
        const normalized: UpdateProgress = {
          percent: Math.min(100, Math.max(0, progress.percent)),
          transferred: progress.transferred,
          total: progress.total,
          bytesPerSecond: progress.bytesPerSecond,
        };
        const wasDownloading = this.state.status === 'downloading';
        this.state = {
          ...this.state,
          status: 'downloading',
          progress: normalized,
        };
        if (!wasDownloading) {
          this.emit({ type: 'update_state', state: this.getState() });
        }
        this.emit({
          type: 'update_progress',
          ...normalized,
        });
      });
      autoUpdater.on('update-downloaded', () => {
        if (this.state.status !== 'downloading' || !this.downloadToken || this.downloadToken.cancelled) {
          return;
        }
        this.downloadToken = null;
        this.logger.runtime('info', 'update', 'update downloaded');
        const finalTotal = this.state.progress?.total || this.state.update?.size || 0;
        const finalProgress: UpdateProgress | null =
          finalTotal > 0
            ? { percent: 100, transferred: finalTotal, total: finalTotal, bytesPerSecond: 0 }
            : this.state.progress
              ? { ...this.state.progress, percent: 100, bytesPerSecond: 0 }
              : null;
        this.setState({
          ...this.state,
          status: 'downloaded',
          progress: finalProgress,
        });
        this.emit({ type: 'update_downloaded' });
      });
      autoUpdater.on('error', (error) => {
        if (isNoReleaseError(error)) {
          this.logger.runtime('info', 'update', 'no release to compare against');
          return;
        }
        const raw = error instanceof Error ? error.message : String(error);
        const message = friendlyUpdateError(error);
        this.logger.runtime('error', 'update', raw);
        if (this.state.status === 'downloading') {
          this.setState({
            ...this.state,
            status: this.state.update ? 'available' : 'idle',
            progress: null,
          });
        }
        this.emitError(message);
      });

      this.applyChannel(this.settings.get().updateChannel);
    }
  }

  private currentAppVersion(): string {
    return this.versionOverride ?? app.getVersion();
  }

  isSupported(): boolean {
    return this.supported;
  }

  getState(): UpdateState {
    return {
      ...this.state,
      update: this.state.update ? { ...this.state.update } : null,
      progress: this.state.progress ? { ...this.state.progress } : null,
    };
  }

  private setState(next: UpdateState): void {
    this.state = next;
    this.emit({ type: 'update_state', state: this.getState() });
  }

  /**
   * `check()` and `download()` reject at the same time the updater emits
   * `error`, so the same failure would reach the user twice. Whichever path
   * reports it first wins.
   */
  private emitError(message: string): void {
    const now = Date.now();
    if (this.lastError && this.lastError.message === message && now - this.lastError.at < 5000) {
      return;
    }
    this.lastError = { message, at: now };
    this.emit({ type: 'update_error', message });
  }

  private resolveFeedSource(): FeedSource | null {
    if (this.feedSourceOverride !== undefined) return this.feedSourceOverride;
    return readFeedSource() ?? (this.mode === 'manual' ? DEFAULT_FEED_SOURCE : null);
  }

  private async fetchAtomReleases(source: FeedSource): Promise<AtomRelease[]> {
    const key = `${source.owner}/${source.repo}`;
    if (
      this.releasesCache &&
      this.releasesCache.key === key &&
      this.releasesCache.expiresAt > Date.now()
    ) {
      return this.releasesCache.releases;
    }
    const releases = await fetchAtomReleases(source, this.fetchImpl);
    this.releasesCache = { key, expiresAt: Date.now() + RELEASE_CACHE_TTL, releases };
    return releases;
  }

  private applyChannel(channel: UpdaterChannel): void {
    autoUpdater.channel = channel === 'preview' ? 'preview' : 'latest';
    autoUpdater.allowPrerelease = channel === 'preview';
  }

  private announceAvailable(
    available: AvailableUpdate,
    preserveDownloaded = false,
  ): AvailableUpdate {
    this.setState({
      supported: this.supported,
      mode: this.mode,
      status: preserveDownloaded ? 'downloaded' : 'available',
      update: available,
      progress: preserveDownloaded ? this.state.progress : null,
    });
    this.emit({
      type: 'update_available',
      ...available,
    });
    return available;
  }

  private announce(
    info: UpdateInfo,
    notes: string | null,
    preserveDownloaded = false,
  ): AvailableUpdate {
    return this.announceAvailable(
      {
        version: info.version,
        size: info.files?.[0]?.size ?? 0,
        notes: notes ?? releaseNotes(info),
      },
      preserveDownloaded,
    );
  }

  private async runCheck(): Promise<UpdateInfo | null> {
    const result = await autoUpdater.checkForUpdates();
    return result?.isUpdateAvailable && result.updateInfo ? result.updateInfo : null;
  }

  private async probe(channel: UpdaterChannel): Promise<UpdateInfo | null> {
    this.applyChannel(channel);
    try {
      return await this.runCheck();
    } catch (error) {
      if (isNoReleaseError(error)) return null;
      throw error;
    }
  }

  /**
   * Points the updater at the release the channel is allowed to see, then asks
   * electron-updater to compare it against the running version. Downloading,
   * checksums, differential patches and the installer handoff stay inside
   * electron-updater; only candidate selection happens here.
   */
  private async selectManual(
    channel: UpdaterChannel,
  ): Promise<{ available: AvailableUpdate; tag: string } | null> {
    const source = this.resolveFeedSource();
    if (!source) return null;
    const current = versionOf(this.currentAppVersion());
    for (const { release, version } of byVersionDescending(
      await this.fetchAtomReleases(source),
    )) {
      if (current && version.compare(current) <= 0) break;
      const channelFile = await channelFileAt(source, release.tag, channel, this.fetchImpl);
      if (!channelFile) continue;
      this.logger.runtime('info', 'update', `update ${version.version} is available`);
      return {
        tag: release.tag,
        available: {
          version: version.version,
          size: 0,
          notes: release.notes,
        },
      };
    }
    return null;
  }

  private async select(
    channel: UpdaterChannel,
  ): Promise<{ info: UpdateInfo; notes: string | null } | null> {
    const source = this.resolveFeedSource();
    if (source) {
      try {
        for (const { release } of byVersionDescending(
          await this.fetchAtomReleases(source),
        )) {
          const channelFile = await channelFileAt(source, release.tag, channel, this.fetchImpl);
          if (!channelFile) continue;
          autoUpdater.channel = channelFile.replace(/\.yml$/, '');
          autoUpdater.allowPrerelease = channel === 'preview';
          autoUpdater.setFeedURL({ provider: 'generic', url: downloadBase(source, release.tag) });
          this.feedOverridden = true;
          this.logger.runtime('info', 'update', `checking ${release.tag}`);
          const info = await this.runCheck();
          return info ? { info, notes: release.notes } : null;
        }
        return null;
      } catch (error) {
        if (this.feedOverridden) throw error;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.runtime('warn', 'update', `release feed unavailable: ${message}`);
      }
    }
    const info = await this.probe(channel);
    return info ? { info, notes: null } : null;
  }

  async check(): Promise<UpdateCheckResult> {
    if (!this.supported) return { status: 'unsupported' };
    if (this.busy) throw new Error('an update check is already running');
    if (this.state.status === 'downloading') {
      throw new Error('an update download is already running');
    }
    const previous = this.getState();
    const previousTag = this.availableReleaseTag;
    this.busy = true;
    this.suppressAnnounce = true;
    this.setState({ ...previous, status: 'checking' });
    try {
      const channel = this.settings.get().updateChannel;
      if (this.mode === 'manual') {
        const selected = await this.selectManual(channel);
        if (!selected) {
          this.availableReleaseTag = null;
          this.setState({
            supported: this.supported,
            mode: this.mode,
            status: 'idle',
            update: null,
            progress: null,
          });
          return { status: 'none', version: this.currentAppVersion() };
        }
        this.availableReleaseTag = selected.tag;
        this.announceAvailable(selected.available);
        return {
          status: 'available',
          ...selected.available,
        };
      }
      const selected = await this.select(channel);
      if (!selected) {
        this.availableReleaseTag = null;
        this.setState({
          supported: this.supported,
          mode: this.mode,
          status: 'idle',
          update: null,
          progress: null,
        });
        return { status: 'none', version: this.currentAppVersion() };
      }
      const keepDownloaded =
        previous.status === 'downloaded' && previous.update?.version === selected.info.version;
      const available = this.announce(selected.info, selected.notes, keepDownloaded);
      return {
        status: 'available',
        ...available,
      };
    } catch (error) {
      if (isNoReleaseError(error)) {
        this.availableReleaseTag = null;
        this.setState({
          supported: this.supported,
          mode: this.mode,
          status: 'idle',
          update: null,
          progress: null,
        });
        return { status: 'none', version: this.currentAppVersion() };
      }
      this.availableReleaseTag = previousTag;
      this.setState(previous);
      this.emitError(friendlyUpdateError(error));
      throw error;
    } finally {
      this.suppressAnnounce = false;
      this.busy = false;
    }
  }

  async download(): Promise<void> {
    if (!this.supported) throw new Error('this build cannot download updates');
    if (this.mode === 'manual') {
      const source = this.resolveFeedSource() ?? DEFAULT_FEED_SOURCE;
      const targetUrl = this.availableReleaseTag
        ? releaseTagUrl(source, this.availableReleaseTag)
        : latestReleaseUrl(source);
      try {
        await this.openExternal(targetUrl);
      } catch (error) {
        this.emitError(friendlyUpdateError(error));
        throw error;
      }
      return;
    }
    if (this.downloadTask) return this.downloadTask;
    if (this.state.status === 'downloaded') return;
    if (this.state.status !== 'available' || !this.state.update) {
      throw new Error('no update available to download');
    }
    const token = new CancellationToken();
    this.downloadToken = token;
    this.setState({
      ...this.state,
      status: 'downloading',
      progress: {
        percent: 0,
        transferred: 0,
        total: this.state.update.size,
        bytesPerSecond: 0,
      },
    });
    let task: Promise<void> | null = null;
    const run = async (): Promise<void> => {
      try {
        const cleanup = this.pendingDownloadCleanup;
        if (cleanup) await cleanup;
        if (token.cancelled) return;
        await autoUpdater.downloadUpdate(token);
      } catch (error) {
        if (token.cancelled) {
          if (this.downloadToken === token && this.state.status === 'downloading') {
            this.setState({
              ...this.state,
              status: this.state.update ? 'available' : 'idle',
              progress: null,
            });
          }
          return;
        }
        if (this.downloadToken === token && this.state.status === 'downloading') {
          this.setState({
            ...this.state,
            status: this.state.update ? 'available' : 'idle',
            progress: null,
          });
        }
        // The event may already have reported it; emitError drops the duplicate.
        this.emitError(friendlyUpdateError(error));
        throw error;
      } finally {
        if (this.downloadToken === token) this.downloadToken = null;
        if (task && this.downloadTask === task) this.downloadTask = null;
        token.dispose();
      }
    };
    task = run();
    this.downloadTask = task;
    return task;
  }

  cancelDownload(): void {
    if (this.state.status !== 'downloading' && !this.downloadToken) return;
    const token = this.downloadToken;
    const task = this.downloadTask;
    this.downloadToken = null;
    this.downloadTask = null;
    if (task) {
      const cleanup = task.catch(() => undefined);
      this.pendingDownloadCleanup = cleanup;
      void cleanup.finally(() => {
        if (this.pendingDownloadCleanup === cleanup) this.pendingDownloadCleanup = null;
      });
    }
    if (token && !token.cancelled) {
      token.cancel();
    }
    this.setState({
      ...this.state,
      status: this.state.update ? 'available' : 'idle',
      progress: null,
    });
    this.logger.runtime('info', 'update', 'update download cancelled');
  }

  install(): void {
    if (!this.supported || this.mode !== 'auto') {
      throw new Error('this build cannot install updates');
    }
    autoUpdater.quitAndInstall();
  }
}
