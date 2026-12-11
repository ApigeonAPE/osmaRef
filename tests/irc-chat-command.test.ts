import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, MatchSessionSchema, type DesktopEvent } from '@osmaref/contracts';
import { ConnectionManager } from '../apps/desktop/src/main/connections';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

function session(transport: 'irc' | 'referee_hub', id: string, roomId: string) {
  return MatchSessionSchema.parse({
    id,
    tournamentId: 'tournament-1',
    matchId: 'match-1',
    tournamentRevision: 1,
    matchName: 'Alpha vs Beta',
    teamOneId: 'team-a',
    teamTwoId: 'team-b',
    transport,
    status: 'active',
    bestOf: 9,
    roomId,
    roomName: 'Room',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

async function createHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-chat-command-'));
  const store = await createAppStore(dir);
  const emitted: DesktopEvent[] = [];
  const logger = {
    runtime: vi.fn(),
    diagnostic: vi.fn(),
    setEmitter: vi.fn(),
    getRuntimeLogs: vi.fn(() => []),
    getDiagnostics: vi.fn(() => []),
  } as unknown as AppLogger;
  const settings = {
    get: () => ({ ...DEFAULT_SETTINGS }),
    getIrcPassword: () => null,
  } as unknown as SettingsStore;
  const server = { osu: {} } as unknown as ServerClient;
  const manager = new ConnectionManager({
    store,
    settings,
    winby: new WinByStore(dir),
    server,
    logger,
    emit: (event) => emitted.push(event),
  });
  const internal = manager as unknown as {
    ircChat: unknown;
    setChannel: (sessionId: string, channel: string) => void;
    onWireMessage: (message: {
      at: string;
      channel: string;
      direction: 'in' | 'out';
      command: 'PRIVMSG' | 'NOTICE';
      nick: string;
      target: string;
      text: string;
      action: boolean;
    }) => void;
  };
  const chat = {
    send: vi.fn(async (channel: string, text: string) => {
      if (channel.startsWith('#')) {
        internal.onWireMessage({
          at: new Date().toISOString(),
          channel,
          direction: 'out',
          command: 'PRIVMSG',
          nick: 'Me',
          target: channel,
          text,
          action: false,
        });
      }
    }),
    recordOutgoing: vi.fn(),
  };
  internal.ircChat = chat;
  return {
    store,
    chat,
    manager,
    internal,
    texts: () =>
      emitted.flatMap((event) => (event.type === 'chat_message' ? [event.message.text] : [])),
    dispose: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('IRC slash commands', () => {
  it('refuses slash lines instead of sending them without the slash', async () => {
    const { store, chat, manager, texts, dispose } = await createHarness();
    try {
      store.saveSession(session('irc', 'session-1', '123'));

      await manager.sendChat('session-1', '/help');

      expect(chat.send).not.toHaveBeenCalled();
      expect(texts()).toContain('unsupported IRC command: /help');
    } finally {
      dispose();
    }
  });

  it('still sends plain chat lines', async () => {
    const { store, chat, manager, internal, texts, dispose } = await createHarness();
    try {
      store.saveSession(session('irc', 'session-1', '123'));
      internal.setChannel('session-1', '#mp_123');

      await manager.sendChat('session-1', 'hello');

      expect(chat.send).toHaveBeenCalledWith('#mp_123', 'hello');
      expect(texts()).toEqual(['hello']);
    } finally {
      dispose();
    }
  });

  it('echoes direct messages locally since they bypass the channel wire observer', async () => {
    const { store, chat, manager, internal, texts, dispose } = await createHarness();
    try {
      store.saveSession(session('irc', 'session-dm', 'BanchoBot'));
      internal.setChannel('session-dm', 'BanchoBot');

      await manager.sendChat('session-dm', 'hi');

      expect(chat.send).toHaveBeenCalledWith('BanchoBot', 'hi');
      expect(texts()).toEqual(['hi']);
    } finally {
      dispose();
    }
  });
});
