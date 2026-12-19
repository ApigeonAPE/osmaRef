import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MatchSessionSchema,
  createEmptyTournament,
  type DesktopEvent,
  type MatchSession,
  type Tournament,
} from '@osmaref/contracts';
import {
  ConnectionManager,
  resolveSlotRulesetId,
} from '../apps/desktop/src/main/connections';
import { createSession } from '@osmaref/domain';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

describe('automatic messages in an IRC room', () => {
  it('sends each configured message in order and echoes it locally', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-automation-'));
    const store = await createAppStore(dir);
    const emitted: DesktopEvent[] = [];
    const send = vi.fn(async (_channel: string, _text: string) => undefined);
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

    try {
      const tournament = createEmptyTournament('Cup');
      tournament.automation.action_applied = [
        { type: 'chat', template: 'first' },
        { type: 'chat', template: 'second' },
      ];
      const session = MatchSessionSchema.parse({
        id: 'session-1',
        tournamentId: tournament.id,
        matchId: 'match-1',
        tournamentRevision: 1,
        matchName: 'Alpha vs Beta',
        teamOneId: '0',
        teamTwoId: '1',
        transport: 'irc',
        status: 'active',
        bestOf: 9,
        roomId: '123',
        roomName: 'Room',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      store.saveSession(session);
      const internal = manager as unknown as {
        ircChat: { send: typeof send; recordOutgoing: ReturnType<typeof vi.fn> };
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
        runAutomation: (
          tournament: Tournament,
          session: MatchSession,
          trigger: 'action_applied',
        ) => void;
      };
      send.mockImplementation(async (channel: string, text: string) => {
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
      });
      internal.ircChat = { send, recordOutgoing: vi.fn() };
      internal.setChannel(session.id, '#mp_123');

      internal.runAutomation(tournament, session, 'action_applied');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(send.mock.calls).toEqual([
        ['#mp_123', 'first'],
        ['#mp_123', 'second'],
      ]);
      expect(emitted.filter((event) => event.type === 'chat_message')).toHaveLength(2);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the acted slot for action_applied messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-automation-'));
    const store = await createAppStore(dir);
    const emitted: DesktopEvent[] = [];
    const send = vi.fn(async (_channel: string, _text: string) => undefined);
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

    try {
      const tournament = createEmptyTournament('Cup');
      const stage = tournament.stages[0]!;
      stage.slots = [
        {
          id: 'slot',
          label: 'NM1',
          category: 'NM',
          beatmapId: 111,
          beatmap: null,
          rulesetId: null,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
      ];
      stage.matches.push({
        id: 'm',
        type: 'match',
        groupId: null,
        teamRedId: 0,
        teamBlueId: 1,
        refereeIds: [],
        scheduledAt: '2026-01-01T00:00:00.000Z',
        result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
        roomMode: 'team_versus',
      });
      tournament.automation.action_applied = [{ type: 'chat', template: '{{slot}}' }];
      store.saveTournament(tournament);

      const session = createSession(
        {
          id: 's',
          tournamentId: tournament.id,
          matchId: 'm',
          matchName: 'Alpha vs Beta',
          teamOneId: '0',
          teamTwoId: '1',
          tournamentRevision: tournament.revision,
          rulesetId: 0,
          matchType: 'team_versus',
          transport: 'irc',
          bestOf: stage.bestOf,
          firstTeamsSet: true,
          now: '2026-01-01T00:00:00.000Z',
        },
        stage.flow,
      );
      session.roomId = '123';
      store.saveSession(session);

      const internal = manager as unknown as {
        ircChat: { send: typeof send };
        channels: Map<string, string>;
        applyAction: (input: {
          sessionId: string;
          kind: 'ban';
          teamId: string;
          slotLabel: string;
        }) => Promise<unknown>;
      };
      internal.ircChat = { send };
      internal.channels.set(session.id, '#mp_123');

      await internal.applyAction({
        sessionId: session.id,
        kind: 'ban',
        teamId: '0',
        slotLabel: 'NM1',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(send.mock.calls).toEqual([['#mp_123', 'NM1']]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('posts rendered messages to the configured discord webhooks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-webhook-'));
    const store = await createAppStore(dir);
    const emitted: DesktopEvent[] = [];
    const send = vi.fn(async (_channel: string, _text: string) => undefined);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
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

    try {
      const tournament = createEmptyTournament('Cup');
      tournament.automation.action_applied = [
        { type: 'chat', template: '{{tournament}} updated' },
      ];
      tournament.webhooks = [
        {
          kind: 'discord',
          name: 'Results',
          url: 'https://discord.com/api/webhooks/1/token',
          triggers: ['action_applied'],
        },
      ];
      const session = MatchSessionSchema.parse({
        id: 'session-hook',
        tournamentId: tournament.id,
        matchId: 'match-1',
        tournamentRevision: 1,
        matchName: 'Alpha vs Beta',
        teamOneId: '0',
        teamTwoId: '1',
        transport: 'irc',
        status: 'active',
        bestOf: 9,
        roomId: '123',
        roomName: 'Room',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      store.saveSession(session);
      const internal = manager as unknown as {
        ircChat: { send: typeof send; recordOutgoing: ReturnType<typeof vi.fn> };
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
        runAutomation: (
          tournament: Tournament,
          session: MatchSession,
          trigger: 'action_applied',
        ) => void;
      };
      send.mockImplementation(async (channel: string, text: string) => {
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
      });
      internal.ircChat = { send, recordOutgoing: vi.fn() };
      internal.setChannel(session.id, '#mp_123');

      internal.runAutomation(tournament, session, 'action_applied');
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(call[0]).toBe('https://discord.com/api/webhooks/1/token');
      expect(call[1].method).toBe('POST');
      const body = JSON.parse(String(call[1].body)) as {
        embeds: { title?: string; description?: string }[];
      };
      expect(body.embeds).toHaveLength(1);
      expect(body.embeds[0]?.title).toBe('Manual action - Alpha vs Beta');
      expect(body.embeds[0]?.description).toBe('Alpha vs Beta');
    } finally {
      vi.unstubAllGlobals();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends structured embeds without any chat message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-webhook-only-'));
    const store = await createAppStore(dir);
    const emitted: DesktopEvent[] = [];
    const send = vi.fn(async (_channel: string, _text: string) => undefined);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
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

    try {
      const tournament = createEmptyTournament('Cup');
      tournament.webhooks = [
        {
          kind: 'discord',
          name: 'Results',
          url: 'https://discord.com/api/webhooks/1/token',
          triggers: ['action_applied'],
        },
      ];
      const session = MatchSessionSchema.parse({
        id: 'session-hook-only',
        tournamentId: tournament.id,
        matchId: 'match-1',
        tournamentRevision: 1,
        matchName: 'Alpha vs Beta',
        teamOneId: '0',
        teamTwoId: '1',
        transport: 'irc',
        status: 'active',
        bestOf: 9,
        roomId: '123',
        roomName: 'Room',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      session.actions = [
        {
          id: 'action-1',
          kind: 'pick',
          teamId: '0',
          slotLabel: 'NM1',
          beatmapId: 12,
          byUserId: null,
          at: '2026-01-01T00:01:00.000Z',
        },
      ];

      const internal = manager as unknown as {
        ircChat: { send: typeof send };
        runAutomation: (
          tournament: Tournament,
          session: MatchSession,
          trigger: 'action_applied',
          extra?: { slot?: string; beatmap_id?: string },
        ) => void;
      };
      internal.ircChat = { send };

      internal.runAutomation(tournament, session, 'action_applied', {
        slot: 'NM1',
        beatmap_id: '12',
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(send).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(call[1].body)) as {
        embeds: { title?: string; description?: string }[];
      };
      expect(body.embeds[0]?.title).toBe('📌 Pick - Alpha vs Beta');
      expect(body.embeds[0]?.description).toBe('Team 1 picked NM1');
    } finally {
      vi.unstubAllGlobals();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs action_applied automation when a lobby selects a beatmap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-automation-'));
    const store = await createAppStore(dir);
    const send = vi.fn(async (_channel: string, _message: string) => undefined);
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
    const manager = new ConnectionManager({
      store,
      settings,
      winby: new WinByStore(dir),
      server: { osu: {} } as unknown as ServerClient,
      logger,
      emit: () => undefined,
    });

    try {
      const tournament = createEmptyTournament('Cup');
      const stage = tournament.stages[0]!;
      stage.slots = [
        {
          id: 'slot_nm1',
          label: 'NM1',
          category: 'NM',
          beatmapId: 1111,
          rulesetId: 0,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
          beatmap: null,
        },
      ];
      stage.matches = [
        {
          type: 'lobby',
          id: 'match_lobby',
          groupId: null,
          refereeIds: [],
          scheduledAt: '2026-01-02T12:00:00.000Z',
          result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
          teamIds: [0],
          roomMode: 'head_to_head',
        },
      ];
      tournament.automation.action_applied = [{ type: 'chat', template: '{{slot}}' }];
      tournament.automation.beatmap_completed = [{ type: 'result' }];
      tournament.automation.beatmap_started = [
        { type: 'chat', template: '{{team_red}} vs {{team_blue}}' },
      ];
      const session = MatchSessionSchema.parse({
        id: 'session-lobby',
        tournamentId: tournament.id,
        matchId: 'match_lobby',
        tournamentRevision: tournament.revision,
        matchName: 'Lobby',
        matchKind: 'lobby',
        participantIds: ['0'],
        teamOneId: '0',
        teamTwoId: '0',
        transport: 'irc',
        status: 'active',
        bestOf: 1,
        roomId: '123',
        roomName: 'Room',
        configSnapshot: tournament,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      store.saveTournament(tournament);
      store.saveSession(session);

      const internal = manager as unknown as {
        ircChat: { send: typeof send };
        channels: Map<string, string>;
        runAutomation: (
          tournament: Tournament,
          session: MatchSession,
          trigger: 'beatmap_started' | 'beatmap_completed',
        ) => void;
      };
      internal.ircChat = { send };
      internal.channels.set(session.id, '#mp_123');

      await manager.selectBeatmap({ sessionId: session.id, slotLabel: 'NM1' });
      const selected = { ...session, currentSlotLabel: 'NM1', currentBeatmapId: 1111 };
      internal.runAutomation(tournament, selected, 'beatmap_started');
      internal.runAutomation(tournament, selected, 'beatmap_completed');
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(send).toHaveBeenCalledWith('#mp_123', 'NM1');
      // A single-team lobby has no opponent, so templates that reference the
      // blue side are dropped and the result has no team series line.
      expect(send).toHaveBeenCalledWith('#mp_123', 'NM1 finished');
      expect(send.mock.calls.every(([, message]) => !message.includes('vs'))).toBe(true);
      expect(send.mock.calls.every(([, message]) => !message.includes('0 - 0'))).toBe(true);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('only calls editBeatmap on pick actions, not on protect or ban', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-action-pick-'));
    const store = await createAppStore(dir);
    const emitted: DesktopEvent[] = [];
    const editBeatmap = vi.fn(async () => undefined);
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

    try {
      const tournament = createEmptyTournament('Cup');
      const stage = tournament.stages[0]!;
      stage.flow = {
        ...stage.flow,
        phases: [
          { id: 'p-protect', action: 'protect', countPerTeam: 1, phaseOrder: 'abab' },
          { id: 'p-ban', action: 'ban', countPerTeam: 1, phaseOrder: 'abab' },
          { id: 'p-pick', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' },
        ],
        triggers: [],
      };
      stage.slots = [
        {
          id: 's1',
          label: 'NM1',
          category: 'NM',
          beatmapId: 101,
          beatmap: null,
          rulesetId: null,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
        {
          id: 's2',
          label: 'NM2',
          category: 'NM',
          beatmapId: 102,
          beatmap: null,
          rulesetId: null,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
        {
          id: 's3',
          label: 'HD1',
          category: 'HD',
          beatmapId: 201,
          beatmap: null,
          rulesetId: null,
          requiredMods: ['HD'],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
        {
          id: 's4',
          label: 'HR1',
          category: 'HR',
          beatmapId: 301,
          beatmap: null,
          rulesetId: null,
          requiredMods: ['HR'],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
        {
          id: 's5',
          label: 'FM1',
          category: 'FM',
          beatmapId: 401,
          beatmap: null,
          rulesetId: 0,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: true,
        },
      ];
      stage.matches.push({
        id: 'm',
        type: 'match',
        groupId: null,
        teamRedId: 0,
        teamBlueId: 1,
        refereeIds: [],
        scheduledAt: '2026-01-01T00:00:00.000Z',
        result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
        roomMode: 'team_versus',
      });
      store.saveTournament(tournament);

      const session = createSession(
        {
          id: 's',
          tournamentId: tournament.id,
          matchId: 'm',
          matchName: 'Alpha vs Beta',
          teamOneId: '0',
          teamTwoId: '1',
          tournamentRevision: tournament.revision,
          rulesetId: 0,
          matchType: 'team_versus',
          transport: 'irc',
          bestOf: stage.bestOf,
          firstTeamsSet: true,
          now: '2026-01-01T00:00:00.000Z',
        },
        stage.flow,
      );
      session.roomId = '123';
      store.saveSession(session);

      const internal = manager as unknown as {
        irc: { editBeatmap: typeof editBeatmap };
      };
      internal.irc = { editBeatmap };

      await manager.applyAction({ sessionId: session.id, kind: 'protect', teamId: '0', slotLabel: 'NM1' });
      await manager.applyAction({ sessionId: session.id, kind: 'protect', teamId: '1', slotLabel: 'NM2' });
      await manager.applyAction({ sessionId: session.id, kind: 'ban', teamId: '0', slotLabel: 'HD1' });
      await manager.applyAction({ sessionId: session.id, kind: 'ban', teamId: '1', slotLabel: 'HR1' });
      expect(editBeatmap).not.toHaveBeenCalled();

      await manager.applyAction({ sessionId: session.id, kind: 'pick', teamId: '0', slotLabel: 'FM1' });
      expect(editBeatmap).toHaveBeenCalledTimes(1);
      expect(editBeatmap).toHaveBeenCalledWith('123', {
        beatmapId: 401,
        rulesetId: 0,
        requiredMods: [],
        allowedMods: [],
        freestyle: false,
        freemod: true,
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('slot ruleset resolution (Keep mode)', () => {
  it('resolves native beatmap mode, explicit converts, and tournament fallback', () => {
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: { mode: 'osu' } }, 'multi')).toBe(0);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: { mode: 'taiko' } }, 'multi')).toBe(1);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: { mode: 'fruits' } }, 'multi')).toBe(2);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: { mode: 'catch' } }, 'multi')).toBe(2);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: { mode: 'mania' } }, 'multi')).toBe(3);

    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: null }, 'mania')).toBe(3);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: null }, 'taiko')).toBe(1);
    expect(resolveSlotRulesetId({ rulesetId: null, beatmap: null }, 'multi')).toBeUndefined();

    // osu! beatmaps keep explicit converts; non-osu! beatmaps always keep native mode.
    expect(resolveSlotRulesetId({ rulesetId: 1, beatmap: { mode: 'osu' } }, 'multi')).toBe(1);
    expect(resolveSlotRulesetId({ rulesetId: 1, beatmap: { mode: 'mania' } }, 'multi')).toBe(3);
    expect(resolveSlotRulesetId({ rulesetId: 0, beatmap: { mode: 'mania' } }, 'multi')).toBe(3);
  });

  it('sends the beatmap native ruleset on pick and selectBeatmap when slot rulesetId is null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-conn-keep-mode-'));
    const store = await createAppStore(dir);
    const editBeatmap = vi.fn(async () => undefined);
    const getBeatmap = vi.fn(async (id: number) => ({
      id,
      title: 'Taiko Map',
      artist: 'Artist',
      difficultyName: 'Oni',
      mapper: 'Mapper',
      mode: 'taiko',
      beatmapsetId: 500,
      beatmapUrl: `https://osu.ppy.sh/b/${id}`,
      coverUrl: 'https://assets.ppy.sh/cover.jpg',
    }));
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
    const server = { osu: { getBeatmap } } as unknown as ServerClient;
    const manager = new ConnectionManager({
      store,
      settings,
      winby: new WinByStore(dir),
      server,
      logger,
      emit: () => undefined,
    });

    try {
      const tournament = createEmptyTournament('Multi Cup');
      tournament.mode = 'multi';
      const stage = tournament.stages[0]!;
      stage.flow = {
        ...stage.flow,
        phases: [{ id: 'p-pick', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }],
        triggers: [],
      };
      stage.slots = [
        {
          id: 's-mania',
          label: 'NM1',
          category: 'NM',
          beatmapId: 501,
          beatmap: {
            id: 501,
            title: 'Mania Map',
            artist: 'Artist',
            mapper: 'Mapper',
            difficultyName: '4K',
            mode: 'mania',
            beatmapsetId: 501,
            beatmapUrl: 'https://osu.ppy.sh/b/501',
            coverUrl: 'https://assets.ppy.sh/501.jpg',
          },
          rulesetId: null,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
        {
          id: 's-taiko',
          label: 'NM2',
          category: 'NM',
          beatmapId: 502,
          beatmap: null,
          rulesetId: null,
          requiredMods: [],
          allowedMods: [],
          freestyle: false,
          freemod: false,
        },
      ];
      stage.matches.push({
        id: 'm1',
        type: 'match',
        groupId: null,
        teamRedId: 0,
        teamBlueId: 1,
        refereeIds: [],
        scheduledAt: '2026-01-01T00:00:00.000Z',
        result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
        roomMode: 'team_versus',
      });
      store.saveTournament(tournament);

      const session = createSession(
        {
          id: 's1',
          tournamentId: tournament.id,
          matchId: 'm1',
          matchName: 'Alpha vs Beta',
          teamOneId: '0',
          teamTwoId: '1',
          tournamentRevision: tournament.revision,
          rulesetId: 0,
          matchType: 'team_versus',
          transport: 'irc',
          bestOf: stage.bestOf,
          firstTeamsSet: true,
          now: '2026-01-01T00:00:00.000Z',
        },
        stage.flow,
      );
      session.roomId = '123';
      store.saveSession(session);

      const internal = manager as unknown as {
        irc: { editBeatmap: typeof editBeatmap };
      };
      internal.irc = { editBeatmap };

      // Cached beatmap.mode on slot resolves directly without an API call.
      await manager.applyAction({ sessionId: session.id, kind: 'pick', teamId: '0', slotLabel: 'NM1' });
      expect(getBeatmap).not.toHaveBeenCalled();
      expect(editBeatmap).toHaveBeenLastCalledWith('123', {
        beatmapId: 501,
        rulesetId: 3,
        requiredMods: [],
        allowedMods: [],
        freestyle: false,
        freemod: false,
      });

      // Missing beatmap.mode fetches metadata via lookupBeatmaps before sending.
      await manager.skipScore({ sessionId: session.id, slotLabel: 'NM1', winner: 'team_one' });
      await manager.applyAction({ sessionId: session.id, kind: 'pick', teamId: '1', slotLabel: 'NM2' });
      expect(getBeatmap).toHaveBeenCalledWith(502);
      expect(editBeatmap).toHaveBeenLastCalledWith('123', {
        beatmapId: 502,
        rulesetId: 1,
        requiredMods: [],
        allowedMods: [],
        freestyle: false,
        freemod: false,
      });

      // selectBeatmap follows the same resolution path.
      store.saveSession({ ...store.getSession(session.id)!, phase: 'tiebreaker' });
      await manager.selectBeatmap({ sessionId: session.id, slotLabel: 'NM1' });
      expect(editBeatmap).toHaveBeenLastCalledWith('123', {
        beatmapId: 501,
        rulesetId: 3,
        requiredMods: [],
        allowedMods: [],
        freestyle: false,
        freemod: false,
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
