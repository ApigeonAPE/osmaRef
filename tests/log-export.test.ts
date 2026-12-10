import { describe, expect, it } from 'vitest';
import type {
  IrcChannelRecord,
  LobbyLogSummary,
  LogEntry,
  SessionEvent,
} from '@osmaref/contracts';
import {
  formatConnectionLog,
  formatIrcChannelLog,
  formatLobbyLog,
  formatPayloadLines,
  formatRuntimeLog,
} from '@osmaref/domain';

const runtimeEntries: LogEntry[] = [
  {
    id: 'log-1',
    at: '2026-01-01T00:00:00.000Z',
    level: 'info',
    scope: 'room',
    message: 'opened room 123',
    details: null,
  },
  {
    id: 'log-2',
    at: '2026-01-01T00:01:00.000Z',
    level: 'error',
    scope: 'ipc',
    message: 'sessions:open: failed',
    details: 'Error: failed\n  at test.ts:1',
  },
];

const lobbyMeta: LobbyLogSummary & { exportedAt: string } = {
  sessionId: 'session-1',
  matchName: 'Alpha vs Beta',
  roomId: '123',
  transport: 'irc',
  bestOf: 9,
  status: 'closed',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T01:00:00.000Z',
  entryCount: 3,
  lastEntryAt: '2026-01-01T00:02:00.000Z',
  exportedAt: '2026-01-02T00:00:00.000Z',
};

const lobbyEntries: SessionEvent[] = [
  {
    id: 'e1',
    sessionId: 'session-1',
    at: '2026-01-01T00:00:00.000Z',
    type: 'session_created',
    category: 'operation',
    actorUserId: null,
    summary: 'opened room 123',
  },
  {
    id: 'e2',
    sessionId: 'session-1',
    at: '2026-01-01T00:01:00.000Z',
    type: 'match_started',
    category: 'game',
    actorUserId: null,
    summary: 'match started (slot NM1, beatmap 100)',
    payload: { slotLabel: 'NM1', beatmapId: 100, players: ['Alice', 'Bob'] },
  },
  {
    id: 'e3',
    sessionId: 'session-1',
    at: '2026-01-01T00:02:00.000Z',
    type: 'chat_message',
    category: 'chat',
    actorUserId: 7,
    summary: 'Player: hello',
    payload: { text: 'hello' },
  },
];

describe('log export formatting', () => {
  it('formats runtime logs with three-tier header, error summary, date grouping and details', () => {
    const text = formatRuntimeLog(runtimeEntries, {
      exportedAt: '2026-01-02T00:00:00.000Z',
      appVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
    });
    expect(text).toContain('==== HEADER ====');
    expect(text).toContain('osmaRef Runtime Log');
    expect(text).toContain('0.1.0 (win32 x64)');
    expect(text).toContain('2 (Error: 1 | Warn: 0 | Info: 1 | Debug: 0)');
    expect(text).toContain('==== ERRORS SUMMARY (Errors: 1 | Warns: 0) ====');
    expect(text).toContain('==== TIMELINE ====');
    expect(text).toContain('--- 2026-01-01 (UTC) ---');
    const timelineStart = text.indexOf('==== TIMELINE ====');
    expect(text.indexOf('opened room 123', timelineStart)).toBeLessThan(
      text.indexOf('sessions:open: failed', timelineStart),
    );
    expect(text).toMatch(/00:01:00\.000\s+\[ERR\]\s+IPC\s+sessions:open: failed/);
    expect(text).toContain('    │ Error: failed\n    │   at test.ts:1');
  });

  it('formats lobby logs with map segments, problem summary and multiline payloads', () => {
    const entriesWithProblem: SessionEvent[] = [
      ...lobbyEntries,
      {
        id: 'e4',
        sessionId: 'session-1',
        at: '2026-01-01T00:03:00.000Z',
        type: 'match_finished',
        category: 'game',
        actorUserId: null,
        summary: 'match finished',
      },
      {
        id: 'e5',
        sessionId: 'session-1',
        at: '2026-01-01T00:04:00.000Z',
        type: 'match_aborted',
        category: 'game',
        actorUserId: null,
        summary: 'mp abort',
      },
    ];
    const text = formatLobbyLog(entriesWithProblem, lobbyMeta);
    expect(text).toContain('==== HEADER ====');
    expect(text).toContain('Alpha vs Beta');
    expect(text).toContain('==== PROBLEMS SUMMARY (1) ====');
    expect(text).toContain('[OP!]  match_aborted');
    expect(text).toContain('--- Lobby & Setup ---');
    expect(text).toContain('--- Map 1: NM1 (beatmap 100) ---');
    expect(text).toContain('--- Post-match ---');
    expect(text).toContain('    │ slotLabel: NM1');
    expect(text).toContain('    │ beatmapId: 100');
    expect(text).toContain('    │   - Alice');
    expect(text).not.toContain('text: hello');
  });

  it('formats IRC channel logs grouped by UTC date', () => {
    const records: IrcChannelRecord[] = [
      {
        at: '2026-01-01T23:59:00.000Z',
        channel: '#mp_123',
        direction: 'in',
        command: 'PRIVMSG',
        nick: 'BanchoBot',
        target: '#mp_123',
        text: 'Match started',
        action: false,
        self: false,
      },
      {
        at: '2026-01-02T00:00:10.000Z',
        channel: '#mp_123',
        direction: 'out',
        command: 'PRIVMSG',
        nick: 'RefBot',
        target: '#mp_123',
        text: '!mp settings',
        action: false,
        self: true,
      },
    ];
    const text = formatIrcChannelLog(records, {
      channel: '#mp_123',
      exportedAt: '2026-01-02T01:00:00.000Z',
    });
    expect(text).toContain('osmaRef IRC Channel Log');
    expect(text).toContain('#mp_123');
    expect(text).toContain('2 (In: 1 | Out: 1)');
    expect(text).toContain('--- 2026-01-01 (UTC) ---');
    expect(text).toContain('23:59:00.000  [IN ]  BanchoBot: Match started');
    expect(text).toContain('--- 2026-01-02 (UTC) ---');
    expect(text).toContain('00:00:10.000  [OUT]  RefBot: !mp settings');
  });
});

describe('log export edge cases', () => {
  it('aligns long scopes and marks a capped runtime export', () => {
    const text = formatRuntimeLog(
      [
        ...runtimeEntries,
        {
          id: 'log-3',
          at: '2026-01-01T00:02:00.000Z',
          level: 'debug',
          scope: 'referee_hub',
          message: 'socket open',
          details: null,
        },
      ],
      {
        exportedAt: '2026-01-02T00:00:00.000Z',
        appVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        truncatedTo: 10000,
      },
    );
    expect(text).toContain('latest 10000');
    expect(text).toMatch(/\[DBG\]\s+REFEREE_HUB\s+socket open/);
    expect(text).toMatch(/\[ERR\]\s+IPC\s+sessions:open: failed/);
  });

  it('formats connection diagnostics with indented details', () => {
    const text = formatConnectionLog(runtimeEntries, {
      exportedAt: '2026-01-02T00:00:00.000Z',
      appVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
    });
    expect(text).toContain('osmaRef Connection Diagnostics');
    expect(text).toContain('2 (Error: 1 | Warn: 0 | Info: 1 | Debug: 0)');
    expect(text).toContain('    │ Error: failed\n    │   at test.ts:1');
  });

  it('marks truncated payloads, splits multiline values, and prints the raw channel path', () => {
    const payloadLines = formatPayloadLines({ text: 'x'.repeat(4000) });
    expect(payloadLines.join('\n')).toMatch(/\(truncated\)/);

    const multiline = formatPayloadLines({ note: 'line one\nline two' });
    expect(multiline).toEqual(['note: line one', '      line two']);

    const text = formatLobbyLog(
      [
        {
          ...lobbyEntries[1]!,
          payload: { text: 'x'.repeat(4000) },
        },
      ],
      {
        ...lobbyMeta,
        exportedAt: '2026-01-02T00:00:00.000Z',
        entryCount: 100,
        truncatedTo: 20000,
        rawLogPath: 'C:\\logs\\irc\\mp_123.ndjson',
      },
    );
    expect(text).toContain('latest 20000');
    expect(text).toMatch(/\(truncated\)/);
    expect(text).toContain('C:\\logs\\irc\\mp_123.ndjson');
  });
});
