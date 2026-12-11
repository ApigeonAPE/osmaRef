import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LogLevel } from '@osmaref/contracts';
import { createAppStore } from '../apps/desktop/src/main/store';
import { AppLogger, formatErrorDetails } from '../apps/desktop/src/main/logger';

describe('AppLogger channels', () => {
  it('persists runtime logs and keeps diagnostics per process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-logger-'));
    const store = await createAppStore(dir);
    const logger = new AppLogger(store);
    try {
      logger.runtime('info', 'app', 'started');
      logger.diagnostic('warn', 'server', 'companion server unreachable');
      logger.diagnostic('error', 'irc', 'connection error');

      expect(store.listRuntimeLogs()).toHaveLength(1);
      expect(logger.getDiagnostics()).toHaveLength(2);
    } finally {
      store.close();
    }

    const reopened = await createAppStore(dir);
    const restarted = new AppLogger(reopened);
    try {
      expect(restarted.getRuntimeLogs()).toHaveLength(1);
      expect(restarted.getDiagnostics()).toEqual([]);
      restarted.runtime('info', 'app', 'started again');
      expect(reopened.listRuntimeLogs()).toHaveLength(2);
    } finally {
      reopened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops entries below the configured minimum level', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-logger-'));
    const store = await createAppStore(dir);
    let level: LogLevel = 'warn';
    const logger = new AppLogger(store, { getLevel: () => level });
    try {
      logger.runtime('info', 'app', 'noise');
      logger.diagnostic('info', 'irc', 'ignored diagnostic');
      logger.runtime('error', 'app', 'kept');
      logger.diagnostic('warn', 'irc', 'kept diagnostic');

      expect(store.listRuntimeLogs().map((entry) => entry.message)).toEqual(['kept']);
      expect(logger.getDiagnostics().map((entry) => entry.message)).toEqual(['kept diagnostic']);

      level = 'info';
      logger.runtime('info', 'app', 'now kept');
      expect(store.listRuntimeLogs().map((entry) => entry.message)).toEqual([
        'kept',
        'now kept',
      ]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marks truncated details and keeps them within the schema limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-logger-'));
    const store = await createAppStore(dir);
    const logger = new AppLogger(store);
    try {
      logger.runtime('error', 'app', 'long stack', 'x'.repeat(9000));
      const entry = store.listRuntimeLogs().at(-1);
      expect(entry?.details?.length).toBeLessThanOrEqual(8000);
      expect(entry?.details).toMatch(/\(truncated\)$/);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps only the newest 500 diagnostics', () => {
    const store = stubStore();
    const logger = new AppLogger(store);
    for (let index = 0; index < 501; index += 1) {
      logger.diagnostic('warn', 'irc', `entry ${index}`, index === 500 ? 'stack line' : undefined);
    }
    const entries = logger.getDiagnostics(500);
    expect(entries).toHaveLength(500);
    expect(entries.at(-1)?.message).toBe('entry 500');
    expect(entries.at(-1)?.details).toBe('stack line');
  });

  it('redacts long-lived credentials but leaves ordinary text alone', () => {
    const store = stubStore();
    const logger = new AppLogger(store);
    logger.runtime('info', 'app', 'Authorization: Bearer abc123');
    logger.runtime('info', 'app', 'access_token=secret-value&x=1');
    logger.runtime('info', 'app', 'PASS hunter2extra');
    logger.runtime('info', 'app', 'the password prompt is expected');

    const messages = logger.getRuntimeLogs().map((entry) => entry.message);
    expect(messages[0]).toBe('Authorization: ***');
    expect(messages[1]).toBe('access_token=***&x=1');
    expect(messages[2]).toBe('PASS ***');
    expect(messages[3]).toBe('the password prompt is expected');
  });

  it('formats nested causes, network metadata, and AggregateError entries', () => {
    const v6 = Object.assign(new Error('connect ENETUNREACH ::1:443'), {
      code: 'ENETUNREACH',
      errno: -51,
      syscall: 'connect',
      address: '::1',
      port: 443,
    });
    const v4 = Object.assign(new Error('connect ETIMEDOUT 1.2.3.4:443'), {
      code: 'ETIMEDOUT',
      address: '1.2.3.4',
      port: 443,
    });
    const agg = new AggregateError([v6, v4], '');
    const fetchErr = new TypeError('fetch failed', { cause: agg });
    const outer = new Error('cannot reach the companion server', { cause: fetchErr });

    const details = formatErrorDetails(outer);
    expect(details).toContain('cannot reach the companion server');
    expect(details).toContain('Caused by: TypeError: fetch failed');
    expect(details).toContain('Error[0]: Error: connect ENETUNREACH ::1:443');
    expect(details).toContain('[code=ENETUNREACH, errno=-51, syscall=connect, address=::1, port=443]');
    expect(details).toContain('Error[1]: Error: connect ETIMEDOUT 1.2.3.4:443');
    expect(details).toContain('[code=ETIMEDOUT, address=1.2.3.4, port=443]');

    const cyclic: Error & { cause?: unknown } = new Error('loop');
    cyclic.cause = cyclic;
    expect(formatErrorDetails(cyclic)).toContain('[circular error reference]');
  });
});

/** Minimal in-memory store for tests that only exercise the logger. */
function stubStore() {
  const entries: import('@osmaref/contracts').LogEntry[] = [];
  return {
    appendRuntimeLog(entry: import('@osmaref/contracts').LogEntry) {
      entries.push(entry);
    },
    listRuntimeLogs(limit = 0) {
      return limit > 0 ? entries.slice(-limit) : [...entries];
    },
    countRuntimeLogs() {
      return entries.length;
    },
    clearRuntimeLogs() {
      entries.length = 0;
    },
  } as unknown as import('../apps/desktop/src/main/store').AppStore;
}
