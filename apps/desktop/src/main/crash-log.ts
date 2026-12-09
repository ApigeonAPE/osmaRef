import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

/** A single crash file stays readable; beyond this it rotates. */
export const MAX_CRASH_LOG_BYTES = 1024 * 1024;
/** Kept as `crash.log.1` and `crash.log.2`. */
const ROTATIONS = 2;

const SEPARATOR = '='.repeat(60);

/**
 * Appends a crash block to `logs/crash.log`.
 *
 * This file covers crashes and startup failures only; ordinary runtime logs
 * stay in the store. Every filesystem error is swallowed: failing to record a
 * crash must not change how the process exits.
 */
export function appendCrashEntry(dir: string, title: string, body?: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'crash.log');
    if (existsSync(file) && statSync(file).size >= MAX_CRASH_LOG_BYTES) rotate(file);
    const text = [
      SEPARATOR,
      `${new Date().toISOString()} ${title}`,
      ...(body ? [body] : []),
      '',
    ].join('\n');
    appendFileSync(file, text, 'utf8');
  } catch {
    // best effort
  }
}

export function crashLogPath(): string {
  return join(app.getPath('userData'), 'logs', 'crash.log');
}

export function writeCrashLog(title: string, body?: string): void {
  appendCrashEntry(join(app.getPath('userData'), 'logs'), title, body);
}

function rotate(file: string): void {
  try {
    rmSync(`${file}.${ROTATIONS}`, { force: true });
    for (let index = ROTATIONS - 1; index >= 1; index -= 1) {
      const from = `${file}.${index}`;
      if (existsSync(from)) renameSync(from, `${file}.${index + 1}`);
    }
    renameSync(file, `${file}.1`);
  } catch {
    // best effort
  }
}
