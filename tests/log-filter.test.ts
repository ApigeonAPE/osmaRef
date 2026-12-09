import { describe, expect, it } from 'vitest';
import type { LogEntry } from '@osmaref/contracts';
import { filterLogEntries } from '@osmaref/domain';

function entry(level: LogEntry['level'], scope: string, message: string, details?: string): LogEntry {
  return { id: `${scope}-${message}`, at: '2026-01-01T00:00:00.000Z', level, scope, message, details: details ?? null };
}

const entries = [
  entry('debug', 'update', 'poll started'),
  entry('info', 'app', 'osmaRef started'),
  entry('warn', 'server', 'companion server unreachable'),
  entry('error', 'ipc', 'sessions:open: boom', 'stack: TypeError at open'),
];

describe('filterLogEntries', () => {
  it('applies a minimum level', () => {
    expect(filterLogEntries(entries, { minLevel: 'warn' }).map((item) => item.level)).toEqual([
      'warn',
      'error',
    ]);
    expect(filterLogEntries(entries, { minLevel: 'error' }).map((item) => item.level)).toEqual([
      'error',
    ]);
  });

  it('matches scope, message and details case-insensitively', () => {
    expect(filterLogEntries(entries, { query: 'SERVER' })).toHaveLength(1);
    expect(filterLogEntries(entries, { query: 'osmaref' })).toHaveLength(1);
    expect(filterLogEntries(entries, { query: 'typeerror' })).toHaveLength(1);
  });

  it('combines level and query', () => {
    expect(filterLogEntries(entries, { minLevel: 'warn', query: 'ipc' })).toHaveLength(1);
    expect(filterLogEntries(entries, { minLevel: 'error', query: 'server' })).toHaveLength(0);
  });
});
