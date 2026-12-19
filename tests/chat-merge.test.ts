import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@osmaref/contracts';
import { mergeChatMessages } from '../apps/desktop/src/renderer/src/chat-merge';

function msg(overrides: Partial<ChatMessage> & { id: string; text: string; at: string }): ChatMessage {
  return {
    channelId: '#mp_123',
    sessionId: 'sess-1',
    userId: null,
    username: 'Other Player',
    self: false,
    system: false,
    action: false,
    source: 'irc',
    ...overrides,
  };
}

describe('mergeChatMessages', () => {
  it('dedupes disk backfill against live messages after IRC reconnect and preserves live IDs', () => {
    const history: ChatMessage[] = [
      msg({ id: 'hist:1', username: 'Old Guy', text: 'before restart', at: '2026-01-01T00:00:00.000Z' }),
      msg({ id: 'hist:2', username: 'Some Player', text: 'hello', at: '2026-01-01T00:05:00.200Z' }),
      msg({ id: 'hist:3', username: 'Me', text: '!mp settings', at: '2026-01-01T00:05:01.000Z', self: true }),
    ];
    const live: ChatMessage[] = [
      msg({ id: 'live-1', username: 'Some_Player', text: 'hello', at: '2026-01-01T00:05:00.800Z' }),
      msg({ id: 'out:1', username: 'Me', text: '!mp settings', at: '2026-01-01T00:05:01.500Z', self: true }),
    ];

    const merged = mergeChatMessages(history, live);
    expect(merged.map((m) => ({ id: m.id, text: m.text }))).toEqual([
      { id: 'hist:1', text: 'before restart' },
      { id: 'live-1', text: 'hello' },
      { id: 'out:1', text: '!mp settings' },
    ]);
  });

  it('dedupes repeated lines 1:1 while preserving an earlier identical backfill line', () => {
    const history: ChatMessage[] = [
      msg({ id: 'hist:old', username: 'Player', text: 'gg', at: '2026-01-01T00:00:00.000Z' }),
      msg({ id: 'hist:1', username: 'Player', text: 'gg', at: '2026-01-01T00:05:00.100Z' }),
      msg({ id: 'hist:2', username: 'Player', text: 'gg', at: '2026-01-01T00:05:01.100Z' }),
    ];
    const live: ChatMessage[] = [
      msg({ id: 'live-1', username: 'Player', text: 'gg', at: '2026-01-01T00:05:00.200Z' }),
      msg({ id: 'live-2', username: 'Player', text: 'gg', at: '2026-01-01T00:05:01.200Z' }),
    ];

    const merged = mergeChatMessages(history, live);
    expect(merged.map((m) => m.id)).toEqual(['hist:old', 'live-1', 'live-2']);
  });

  it('does not treat hist: self messages as server echoes for new sends within 30s', () => {
    const history: ChatMessage[] = [
      msg({ id: 'hist:1', username: 'Me', text: 'glhf', at: '2026-01-01T00:00:00.000Z', self: true }),
    ];
    const live: ChatMessage[] = [
      msg({ id: 'out:1', username: 'Me', text: 'glhf', at: '2026-01-01T00:00:10.000Z', self: true }),
    ];

    const merged = mergeChatMessages(history, live);
    expect(merged.map((m) => m.id)).toEqual(['hist:1', 'out:1']);
  });

  it('keeps pairing local/out echoes with non-history server self copies within 30s', () => {
    const history: ChatMessage[] = [
      msg({ id: 'srv-1', username: 'Me', text: 'hello', at: '2026-01-01T00:00:02.000Z', self: true }),
    ];
    const live: ChatMessage[] = [
      msg({ id: 'local:1', username: 'Me', text: 'hello', at: '2026-01-01T00:00:00.000Z', self: true }),
      msg({ id: 'out:2', username: 'Me', text: 'hello', at: '2026-01-01T00:00:01.000Z', self: true }),
    ];

    const merged = mergeChatMessages(history, live);
    expect(merged.map((m) => m.id)).toEqual(['out:2', 'srv-1']);
  });
});
