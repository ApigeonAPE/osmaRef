import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_CRASH_LOG_BYTES, appendCrashEntry } from '../apps/desktop/src/main/crash-log';

describe('crash log', () => {
  it('appends a timestamped block', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-crash-'));
    try {
      appendCrashEntry(dir, 'uncaught exception', 'Error: boom');
      const text = readFileSync(join(dir, 'crash.log'), 'utf8');
      expect(text).toContain('uncaught exception');
      expect(text).toContain('Error: boom');
      expect(text).toMatch(/={10,}\n\d{4}-\d{2}-\d{2}T/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rotates once the file reaches the size limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-crash-'));
    try {
      writeFileSync(join(dir, 'crash.log'), 'x'.repeat(MAX_CRASH_LOG_BYTES));
      appendCrashEntry(dir, 'startup failed', 'second block');
      expect(existsSync(join(dir, 'crash.log.1'))).toBe(true);
      expect(readFileSync(join(dir, 'crash.log'), 'utf8')).toContain('second block');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never throws when the directory cannot be created', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-crash-'));
    const file = join(dir, 'not-a-directory');
    writeFileSync(file, 'occupied');
    try {
      expect(() => appendCrashEntry(file, 'boom')).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
