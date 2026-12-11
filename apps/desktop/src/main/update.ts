import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import type { DesktopEvent, UpdateCheckResult } from '@osmaref/contracts';
import type { AppLogger } from './logger';
import type { SettingsStore } from './settings';

/**
 * The NSIS installer ships `resources/app-update.yml`, while the portable zip
 * does not. Its absence is the only reliable way to tell the two builds apart
 * at runtime, and it doubles as the updater feed itself.
 *
 * `npm run dev:install` makes a development build behave like the installed
 * NSIS app: the updater reads `dev-app-update.yml` and the running version is
 * reported as 0.0.0, so any published release is offered as an update.
 */
const isWindows = process.platform === 'win32';
export const devInstall = isWindows && !app.isPackaged && process.env.OSMAREF_DEV_INSTALL === '1';

// The published update feed currently ships Windows installers only.
export const updatesSupported =
  isWindows && ((app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'))) || devInstall);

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

const RELEASE_CACHE_TTL = 10 * 60 * 1000;
let releasesCache: { expiresAt: number; releases: AtomRelease[] } | null = null;

/**
 * The updater feed is a GitHub release directory, so the owner and repo are
 * already part of the packaged config. Reading them keeps this in sync when
 * the repository moves instead of hardcoding it here.
 */
function readFeedSource(): FeedSource | null {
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
  if (releasesCache && releasesCache.expiresAt > Date.now()) return releasesCache.releases;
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
  releasesCache = { expiresAt: Date.now() + RELEASE_CACHE_TTL, releases };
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

export class UpdateManager {
  private busy = false;
  private suppressAnnounce = false;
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
  ) {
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
      this.emit({
        type: 'update_progress',
        percent: Math.min(100, Math.max(0, progress.percent)),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      });
    });
    autoUpdater.on('update-downloaded', () => {
      this.logger.runtime('info', 'update', 'update downloaded');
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
      this.emitError(message);
    });

    this.applyChannel(this.settings.get().updateChannel);
  }

  isSupported(): boolean {
    return updatesSupported;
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

  private applyChannel(channel: UpdaterChannel): void {
    autoUpdater.channel = channel === 'preview' ? 'preview' : 'latest';
    autoUpdater.allowPrerelease = channel === 'preview';
  }

  private announce(info: UpdateInfo, notes: string | null): void {
    this.emit({
      type: 'update_available',
      version: info.version,
      size: info.files?.[0]?.size ?? 0,
      notes: notes ?? releaseNotes(info),
    });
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
  private async select(
    channel: UpdaterChannel,
  ): Promise<{ info: UpdateInfo; notes: string | null } | null> {
    const source = readFeedSource();
    if (source) {
      try {
        for (const { release } of byVersionDescending(
          await fetchAtomReleases(source, this.fetchImpl),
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
    if (!updatesSupported) return { status: 'unsupported' };
    if (this.busy) throw new Error('an update check is already running');
    this.busy = true;
    this.suppressAnnounce = true;
    try {
      const selected = await this.select(this.settings.get().updateChannel);
      if (!selected) return { status: 'none', version: app.getVersion() };
      this.announce(selected.info, selected.notes);
      return {
        status: 'available',
        version: selected.info.version,
        size: selected.info.files?.[0]?.size ?? 0,
        notes: selected.notes ?? releaseNotes(selected.info),
      };
    } catch (error) {
      if (isNoReleaseError(error)) return { status: 'none', version: app.getVersion() };
      this.emitError(friendlyUpdateError(error));
      throw error;
    } finally {
      this.suppressAnnounce = false;
      this.busy = false;
    }
  }

  async download(): Promise<void> {
    if (!updatesSupported) throw new Error('this build cannot download updates');
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      // The event may already have reported it; emitError drops the duplicate.
      this.emitError(friendlyUpdateError(error));
      throw error;
    }
  }

  install(): void {
    if (!updatesSupported) throw new Error('this build cannot install updates');
    autoUpdater.quitAndInstall();
  }
}
