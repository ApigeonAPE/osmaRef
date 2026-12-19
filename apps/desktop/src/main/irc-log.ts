import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { IrcChannelRecordSchema, type IrcChannelRecord } from '@osmaref/contracts';

/** One channel file rotates after this many bytes. */
export const MAX_IRC_LOG_BYTES = 8 * 1024 * 1024;
/** Maximum number of recent history messages read for chat backfill. */
export const MAX_IRC_HISTORY_READ = 500;
/** Chunk size used when reading channel logs backwards from the tail. */
const TAIL_CHUNK_BYTES = 64 * 1024;
/** Kept as `<channel>.ndjson.1` and `.2`. */
const ROTATIONS = 2;

export interface IrcChannelLogEntry {
  /** Stable identifier derived from `<fileName>:<byteOffset>`. */
  id: string;
  record: IrcChannelRecord;
}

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

  /**
   * Reads up to `limit` most recent PRIVMSG records for `channel`, walking
   * backwards from the active file into rotated `.1` / `.2` files.
   */
  async readRecent(channel: string, limit: number): Promise<IrcChannelLogEntry[]> {
    const safeLimit = Math.max(0, Math.min(MAX_IRC_HISTORY_READ, Math.floor(limit)));
    if (safeLimit === 0) return [];
    await this.idle();

    const baseFile = channelFilePath(this.dir, channel);
    const channelLower = channel.toLowerCase();
    const candidates = [baseFile];
    for (let i = 1; i <= ROTATIONS; i += 1) {
      candidates.push(`${baseFile}.${i}`);
    }

    const collected: IrcChannelLogEntry[] = [];
    for (const file of candidates) {
      if (collected.length >= safeLimit) break;
      const entries = await readRecentFromFile(
        file,
        basename(file),
        channelLower,
        safeLimit - collected.length,
      );
      collected.push(...entries);
    }

    return collected.reverse();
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

function parseChannelHistoryLine(
  lineBuf: Buffer,
  fileName: string,
  byteOffset: number,
  channelLower: string,
): IrcChannelLogEntry | null {
  const trimmed = lineBuf.toString('utf8').trim();
  if (!trimmed) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const parsed = IrcChannelRecordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const record = parsed.data;
  if (record.command !== 'PRIVMSG') return null;
  if (record.channel.toLowerCase() !== channelLower) return null;
  return {
    id: `${fileName}:${byteOffset}`,
    record,
  };
}

/** Reads matching PRIVMSG entries backwards from a single file (newest first). */
async function readRecentFromFile(
  filePath: string,
  fileName: string,
  channelLower: string,
  limit: number,
): Promise<IrcChannelLogEntry[]> {
  if (limit <= 0) return [];
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  const found: IrcChannelLogEntry[] = [];
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0) return [];
    let pos = info.size;
    let carry: Buffer = Buffer.alloc(0);
    handle = await open(filePath, 'r');

    while (pos > 0 && found.length < limit) {
      const readSize = Math.min(TAIL_CHUNK_BYTES, pos);
      pos -= readSize;
      const chunk = Buffer.alloc(readSize);
      const { bytesRead } = await handle.read(chunk, 0, readSize, pos);
      if (bytesRead === 0) break;
      const slice = bytesRead === readSize ? chunk : chunk.subarray(0, bytesRead);
      const combined = carry.length > 0 ? Buffer.concat([slice, carry]) : slice;

      let lineEnd = combined.length;
      for (let i = combined.length - 1; i >= 0; i -= 1) {
        if (combined[i] !== 0x0a) continue;
        const lineBuf = combined.subarray(i + 1, lineEnd);
        const lineStartOffset = pos + i + 1;
        lineEnd = i;
        const entry = parseChannelHistoryLine(lineBuf, fileName, lineStartOffset, channelLower);
        if (entry) {
          found.push(entry);
          if (found.length >= limit) return found;
        }
      }
      carry = combined.subarray(0, lineEnd);
    }

    if (carry.length > 0 && found.length < limit) {
      const entry = parseChannelHistoryLine(carry, fileName, 0, channelLower);
      if (entry) found.push(entry);
    }
  } catch {
    // Missing or unreadable rotated file stops reading this file only.
  } finally {
    await handle?.close().catch(() => {});
  }
  return found;
}
