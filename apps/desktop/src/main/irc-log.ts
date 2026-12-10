import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { IrcChannelRecord } from '@osmaref/contracts';

/** One channel file rotates after this many bytes. */
export const MAX_IRC_LOG_BYTES = 8 * 1024 * 1024;
/** Kept as `<channel>.ndjson.1` and `.2`. */
const ROTATIONS = 2;

/** Turns `#mp_123` into a filename stem that survives every filesystem. */
export function channelFileStem(channel: string): string {
  return channel
    .replace(/^#/, '')
    .replace(/[^a-z0-9_.-]+/gi, '_')
    .toLowerCase();
}

export function channelFilePath(dir: string, channel: string): string {
  return join(dir, `${channelFileStem(channel)}.ndjson`);
}

/**
 * Raw channel log: one NDJSON line per wire message.
 *
 * Writes are serialised and never block the message path. This is deliberately
 * outside the store, so it needs no schema or migration, and it is not affected
 * by the runtime log level.
 */
export class IrcChannelLog {
  private queue: Promise<void> = Promise.resolve();
  private reported = false;

  constructor(
    private readonly dir: string,
    /** Called at most once per process when a write fails. */
    private readonly onError?: (message: string) => void,
    /** Test hook; production uses {@link MAX_IRC_LOG_BYTES}. */
    private readonly maxBytes = MAX_IRC_LOG_BYTES,
  ) {}

  append(record: IrcChannelRecord): void {
    const line = `${JSON.stringify(record)}\n`;
    this.queue = this.queue
      .then(async () => {
        await mkdir(this.dir, { recursive: true });
        const file = channelFilePath(this.dir, record.channel);
        await this.rotateIfNeeded(file);
        await appendFile(file, line, 'utf8');
      })
      .catch((error: unknown) => {
        if (this.reported) return;
        this.reported = true;
        const message = error instanceof Error ? error.message : String(error);
        this.onError?.(message);
      });
  }

  /** Resolves once every queued write has finished; used by tests and shutdown. */
  idle(): Promise<void> {
    return this.queue;
  }

  private async rotateIfNeeded(file: string): Promise<void> {
    try {
      const info = await stat(file);
      if (info.size < this.maxBytes) return;
    } catch {
      return;
    }
    await rm(`${file}.${ROTATIONS}`, { force: true });
    for (let index = ROTATIONS - 1; index >= 1; index -= 1) {
      try {
        await rename(`${file}.${index}`, `${file}.${index + 1}`);
      } catch {
        // The older file may not exist yet.
      }
    }
    await rename(file, `${file}.1`);
  }
}

export interface IrcChannelLogInfo {
  channel: string;
  fileKey: string;
  sizeBytes: number;
  updatedAt: string;
  rotatedCount: number;
}

const SAFE_FILE_KEY_RE = /^[a-z0-9_.-]+$/i;
const HEADER_PEEK_BYTES = 4096;

function isSafeFileKey(fileKey: string): boolean {
  return Boolean(fileKey) && !fileKey.includes('..') && SAFE_FILE_KEY_RE.test(fileKey);
}

function assertSafeFileKey(fileKey: string): string {
  if (!isSafeFileKey(fileKey)) {
    throw new Error(`Invalid IRC log file key: ${fileKey}`);
  }
  return fileKey;
}

/** Lists all local IRC channel log files under `dir`, newest first. */
export async function listChannelLogs(dir: string): Promise<IrcChannelLogInfo[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const activeFiles = entries.filter((name) => name.endsWith('.ndjson'));
  const summaries: IrcChannelLogInfo[] = [];

  for (const name of activeFiles) {
    const fileKey = name.slice(0, -'.ndjson'.length);
    if (!isSafeFileKey(fileKey)) continue;
    const fullPath = join(dir, name);
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) continue;
      let rotatedCount = 0;
      for (let i = 1; i <= ROTATIONS; i += 1) {
        if (entries.includes(`${name}.${i}`)) rotatedCount += 1;
      }
      const channel = await inferChannelName(fullPath, fileKey);
      summaries.push({
        channel,
        fileKey,
        sizeBytes: info.size,
        updatedAt: info.mtime.toISOString(),
        rotatedCount,
      });
    } catch {
      // Skip unreadable or concurrently deleted files.
    }
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function inferChannelName(filePath: string, fileKey: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, 'r');
    const buf = Buffer.alloc(HEADER_PEEK_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEADER_PEEK_BYTES, 0);
    const head = buf.subarray(0, bytesRead).toString('utf8');
    const firstLine = head.split(/\r?\n/, 1)[0]?.trim();
    if (firstLine) {
      const parsed = JSON.parse(firstLine) as Partial<IrcChannelRecord>;
      if (typeof parsed.channel === 'string' && parsed.channel.length > 0) {
        return parsed.channel;
      }
    }
  } catch {
    // Fallback to fileKey below.
  } finally {
    await handle?.close().catch(() => {});
  }
  return fileKey.startsWith('#') ? fileKey : `#${fileKey}`;
}

function parseNdjsonLines(raw: string): IrcChannelRecord[] {
  const records: IrcChannelRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as IrcChannelRecord);
    } catch {
      // Ignore malformed lines.
    }
  }
  return records;
}

/** Reads all records (including rotated `.2` / `.1` files) and raw NDJSON text. */
export async function readChannelLogAll(
  dir: string,
  fileKey: string,
): Promise<{ records: IrcChannelRecord[]; rawNdjson: string }> {
  const safeKey = assertSafeFileKey(fileKey);
  const basePath = join(dir, `${safeKey}.ndjson`);
  const candidates: string[] = [];
  for (let i = ROTATIONS; i >= 1; i -= 1) {
    candidates.push(`${basePath}.${i}`);
  }
  candidates.push(basePath);

  const chunks: string[] = [];
  for (const file of candidates) {
    try {
      const content = await readFile(file, 'utf8');
      if (content) {
        chunks.push(content.endsWith('\n') ? content : `${content}\n`);
      }
    } catch {
      // File may not exist.
    }
  }
  const rawNdjson = chunks.join('');
  return {
    records: parseNdjsonLines(rawNdjson),
    rawNdjson,
  };
}
