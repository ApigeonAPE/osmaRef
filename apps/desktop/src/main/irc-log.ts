import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises';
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
