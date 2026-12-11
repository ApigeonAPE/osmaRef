import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MatchSessionSchema,
  RoomSnapshotSchema,
  type DesktopEvent,
  type RoomSnapshot,
} from '@osmaref/contracts';
import { IrcChatTransport, IrcClient, type ChatEnvelope } from '@osmaref/adapters';
import { ConnectionManager } from '../apps/desktop/src/main/connections';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';
import { IrcChannelLog, channelFilePath } from '../apps/desktop/src/main/irc-log';

function snapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return RoomSnapshotSchema.parse({
    roomId: '123',
    name: 'Room',
    chatChannelId: '#mp_123',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

describe('ConnectionManager lobby log integration', () => {
  it('records room changes, chat and match events and keeps them after removal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-log-'));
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
      onTransportEvent: (kind: 'irc' | 'referee_hub', event: unknown) => void;
      onChat: (envelope: ChatEnvelope, source: 'irc' | 'referee_hub') => void;
    };

    try {
      store.saveSession(
        MatchSessionSchema.parse({
          id: 'session-1',
          tournamentId: 'tournament-1',
          matchId: 'match-1',
          tournamentRevision: 1,
          matchName: 'Alpha vs Beta',
          teamOneId: 'team-a',
          teamTwoId: 'team-b',
          transport: 'irc',
          status: 'active',
          bestOf: 9,
          roomId: '123',
          roomName: 'Room',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      );

      internal.onTransportEvent('irc', { type: 'room_joined', snapshot: snapshot() });
      internal.onTransportEvent('irc', {
        type: 'room_updated',
        snapshot: snapshot({
          currentBeatmapId: 200,
          maxParticipants: 8,
          players: [
            { userId: 1, username: 'Alpha', team: 'red', slot: 0, status: 'idle', mods: [] },
            { userId: 2, username: 'Beta', team: 'blue', slot: 1, status: 'ready', mods: [] },
          ],
        }),
      });
      internal.onChat(
        {
          id: 'chat-1',
          channelId: '#mp_123',
          userId: 2,
          username: 'Beta',
          text: 'hello',
          at: '2026-01-01T00:02:00.000Z',
          self: false,
          system: false,
        },
        'irc',
      );
      internal.onTransportEvent('irc', {
        type: 'match_started',
        roomId: '123',
        playlistItemId: null,
      });
      internal.onTransportEvent('irc', { type: 'room_closed', roomId: '123' });

      const events = store.listEvents('session-1');
      const types = events.map((event) => event.type);
      expect(types).toContain('player_joined');
      expect(types).toContain('beatmap_changed');
      expect(types).toContain('room_settings_changed');
      expect(types).toContain('chat_message');
      expect(types).toContain('match_started');
      expect(types).toContain('room_left');

      const chat = events.find((event) => event.type === 'chat_message');
      expect(chat?.category).toBe('message');
      expect(chat?.summary).toBe('Beta: hello');
      expect(chat?.payload).toMatchObject({ text: 'hello' });

      const summary = store.listLobbyLogs()[0];
      expect(summary).toMatchObject({
        sessionId: 'session-1',
        matchName: 'Alpha vs Beta',
        roomId: '123',
        entryCount: events.length,
      });

      store.deleteSession('session-1');
      expect(store.getSession('session-1')).toBeNull();
      expect(store.listEvents('session-1')).toHaveLength(events.length);
      expect(store.listLobbyLogs()[0]?.sessionId).toBe('session-1');

      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ConnectionManager IRC wire messages', () => {
  async function setup(storeIrcMessageHistory: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-wire-'));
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
      get: () => ({ ...DEFAULT_SETTINGS, storeIrcMessageHistory, ircUsername: 'Me' }),
      getIrcPassword: () => null,
    } as unknown as SettingsStore;
    const ircLog = new IrcChannelLog(join(dir, 'logs', 'irc'));
    const manager = new ConnectionManager({
      store,
      settings,
      winby: new WinByStore(dir),
      server: { osu: {} } as unknown as ServerClient,
      logger,
      ircLog,
      emit: (event) => emitted.push(event),
    });
    const internal = manager as unknown as {
      onTransportEvent: (kind: 'irc' | 'referee_hub', event: unknown) => void;
      onChat: (envelope: ChatEnvelope, source: 'irc' | 'referee_hub') => void;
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
    store.saveSession(
      MatchSessionSchema.parse({
        id: 'session-1',
        tournamentId: 'tournament-1',
        matchId: 'match-1',
        tournamentRevision: 1,
        matchName: 'Alpha vs Beta',
        teamOneId: 'team-a',
        teamTwoId: 'team-b',
        transport: 'irc',
        status: 'active',
        bestOf: 9,
        roomId: '123',
        roomName: 'Room',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    internal.onTransportEvent('irc', { type: 'room_joined', snapshot: snapshot() });
    return { dir, store, manager, internal, ircLog, emitted };
  }

  it('writes every outgoing PRIVMSG to the room log and live chat, including !mp commands', async () => {
    const { dir, store, internal, emitted } = await setup(true);
    try {
      internal.onWireMessage({
        at: '2026-01-01T00:02:00.000Z',
        channel: '#mp_123',
        direction: 'out',
        command: 'PRIVMSG',
        nick: 'Me',
        target: '#mp_123',
        text: '!mp password secret',
        action: false,
      });
      const events = store.listEvents('session-1');
      const messages = events.filter((event) => event.type === 'chat_message');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ category: 'message', summary: 'Me: !mp password secret' });
      expect(messages[0]?.payload).toMatchObject({ text: '!mp password secret', self: true });
      const liveChat = emitted.filter((event) => event.type === 'chat_message');
      expect(liveChat).toHaveLength(1);
      expect(liveChat[0]).toMatchObject({
        type: 'chat_message',
        message: {
          sessionId: 'session-1',
          channelId: '#mp_123',
          text: '!mp password secret',
          self: true,
          source: 'irc',
        },
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the channel file off until the setting is enabled', async () => {
    const off = await setup(false);
    try {
      off.internal.onWireMessage({
        at: '2026-01-01T00:02:00.000Z',
        channel: '#mp_123',
        direction: 'in',
        command: 'PRIVMSG',
        nick: 'Alpha',
        target: '#mp_123',
        text: 'hello',
        action: false,
      });
      await off.ircLog.idle();
      expect(existsSync(channelFilePath(join(off.dir, 'logs', 'irc'), '#mp_123'))).toBe(false);
    } finally {
      off.store.close();
      rmSync(off.dir, { recursive: true, force: true });
    }

    const on = await setup(true);
    try {
      on.internal.onWireMessage({
        at: '2026-01-01T00:02:00.000Z',
        channel: '#mp_123',
        direction: 'in',
        command: 'PRIVMSG',
        nick: 'Alpha',
        target: '#mp_123',
        text: 'hello',
        action: false,
      });
      await on.ircLog.idle();
      const file = channelFilePath(join(on.dir, 'logs', 'irc'), '#mp_123');
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ direction: 'in', self: false, text: 'hello' });
    } finally {
      on.store.close();
      rmSync(on.dir, { recursive: true, force: true });
    }
  });

  it('writes the outgoing line once and drops the server echo', async () => {
    const { dir, store, internal, ircLog } = await setup(true);
    try {
      internal.onWireMessage({
        at: new Date().toISOString(),
        channel: '#mp_123',
        direction: 'out',
        command: 'PRIVMSG',
        nick: 'Me',
        target: '#mp_123',
        text: 'hello',
        action: false,
      });
      internal.onWireMessage({
        at: new Date().toISOString(),
        channel: '#mp_123',
        direction: 'in',
        command: 'PRIVMSG',
        nick: 'Me',
        target: '#mp_123',
        text: 'hello',
        action: false,
      });
      internal.onChat(
        {
          id: 'echo-1',
          channelId: '#mp_123',
          userId: 99,
          username: 'Me',
          text: 'hello',
          at: new Date().toISOString(),
          self: true,
          system: false,
        },
        'irc',
      );
      const messages = store
        .listEvents('session-1')
        .filter((event) => event.type === 'chat_message');
      expect(messages).toHaveLength(1);

      await ircLog.idle();
      const file = channelFilePath(join(dir, 'logs', 'irc'), '#mp_123');
      const records = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(records.map((record) => record.direction)).toEqual(['out', 'in']);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caches outgoing IRC commands in chat history even before session channel binding', async () => {
    const { dir, store, manager, internal } = await setup(false);
    try {
      const client = new IrcClient({
        host: 'example',
        port: 6667,
        username: 'Me',
        password: 'token',
      });
      const ircChat = new IrcChatTransport(client, 'Me');
      (manager as unknown as { ircChat: IrcChatTransport }).ircChat = ircChat;

      internal.onWireMessage({
        at: '2026-01-01T00:01:00.000Z',
        channel: '#mp_999',
        direction: 'out',
        command: 'PRIVMSG',
        nick: 'Me',
        target: '#mp_999',
        text: '!mp set 2 3 10',
        action: false,
      });
      internal.onWireMessage({
        at: '2026-01-01T00:02:00.000Z',
        channel: '#mp_123',
        direction: 'out',
        command: 'PRIVMSG',
        nick: 'Me',
        target: '#mp_123',
        text: '!mp map 12345 0',
        action: false,
      });

      expect((await ircChat.history('#MP_999', 10)).map((m) => m.text)).toEqual(['!mp set 2 3 10']);
      const history = await manager.chatHistory('session-1', 10);
      expect(history.map((m) => m.text)).toEqual(['!mp map 12345 0']);
      expect(history[0]?.id.startsWith('out:')).toBe(true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
