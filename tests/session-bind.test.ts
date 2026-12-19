import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MatchSessionSchema,
  createEmptyTournament,
  type DesktopEvent,
  type Tournament,
} from '@osmaref/contracts';
import { ConnectionManager } from '../apps/desktop/src/main/connections';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

function fixture(): Tournament {
  const tournament = createEmptyTournament('Bind Cup');
  const stage = tournament.stages[0]!;
  stage.flow = { phases: [{ action: 'pick', countPerTeam: 1, order: 'abab' }], triggers: [] };
  stage.matches = [
    {
      type: 'match',
      id: 'k7m2p9x4',
      groupId: null,
      refereeIds: [],
      scheduledAt: '2026-01-02T12:00:00.000Z',
      result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
      teamRedId: tournament.teams[0]!.id,
      teamBlueId: tournament.teams[1]!.id,
      roomMode: 'team_versus',
    },
  ];
  return tournament;
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-bind-'));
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
  return { dir, store, manager, emitted };
}

function quickSession(roomId: string) {
  return MatchSessionSchema.parse({
    id: 'sess_quick',
    tournamentId: 'quick_none',
    matchId: 'quick_match',
    tournamentRevision: 1,
    matchName: 'Quick room',
    teamOneId: '0',
    teamTwoId: '1',
    transport: 'irc',
    status: 'active',
    bestOf: 3,
    roomId,
    roomName: 'osu! room',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

describe('binding a room to a stored match', () => {
  it('rewrites the session and stores the MP link on the match', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      store.saveSession(quickSession('990001'));

      const bound = await manager.bindSessionRoom({
        sessionId: 'sess_quick',
        tournamentId: tournament.id,
        matchId: 'k7m2p9x4',
      });

      expect(bound.id).toBe('sess_quick');
      expect(bound.tournamentId).toBe(tournament.id);
      expect(bound.matchId).toBe('k7m2p9x4');
      expect(bound.roomId).toBe('990001');
      expect(bound.transport).toBe('irc');

      const saved = store.getTournament(tournament.id)!;
      const match = saved.stages[0]!.matches[0]!;
      expect(match.result.roomIds).toEqual([990001]);
      expect(match.result.activeRoomId).toBe(990001);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds its room to a match that already has an MP link', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      tournament.stages[0]!.matches[0]!.result.roomIds = [123456];
      tournament.stages[0]!.matches[0]!.result.activeRoomId = 123456;
      store.saveTournament(tournament);
      store.saveSession(quickSession('990002'));

      await manager.bindSessionRoom({
        sessionId: 'sess_quick',
        tournamentId: tournament.id,
        matchId: 'k7m2p9x4',
      });
      const saved = store.getTournament(tournament.id)!;
      const match = saved.stages[0]!.matches[0]!;
      expect(match.type).toBe('match');
      if (match.type !== 'match') throw new Error('expected match fixture');
      expect(match.result.roomIds).toEqual([123456, 990002]);
      expect(match.result.activeRoomId).toBe(990002);
      expect(match.result.scoreRed).toBe(0);
      expect(match.result.beatmaps).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to rebind a room that is already bound', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      store.saveSession(quickSession('990003'));

      const bound = await manager.bindSessionRoom({
        sessionId: 'sess_quick',
        tournamentId: tournament.id,
        matchId: 'k7m2p9x4',
      });
      store.saveSession(bound);

      await expect(
        manager.bindSessionRoom({
          sessionId: bound.id,
          tournamentId: tournament.id,
          matchId: 'k7m2p9x4',
        }),
      ).rejects.toThrow('already bound');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('binds a room to a single-team lobby fixture', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = createEmptyTournament('Solo Lobby Cup');
      tournament.stages[0]!.flow = null;
      tournament.stages[0]!.matches = [
        {
          type: 'lobby',
          id: 'q0b1y2z3',
          groupId: null,
          refereeIds: [],
          scheduledAt: '2026-01-02T12:00:00.000Z',
          teamIds: [tournament.teams[0]!.id],
          roomMode: 'head_to_head',
          result: { roomIds: [], activeRoomId: null, beatmaps: [] },
        },
      ];
      store.saveTournament(tournament);
      store.saveSession(quickSession('990004'));

      const bound = await manager.bindSessionRoom({
        sessionId: 'sess_quick',
        tournamentId: tournament.id,
        matchId: 'q0b1y2z3',
      });
      expect(bound.matchKind).toBe('lobby');
      expect(bound.participantIds).toEqual([String(tournament.teams[0]!.id)]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses binding across mismatched platforms', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      tournament.platform = 'lazer';
      delete tournament.stages[0]!.winCondition;
      store.saveTournament(tournament);
      store.saveSession(quickSession('990005'));

      await expect(
        manager.bindSessionRoom({
          sessionId: 'sess_quick',
          tournamentId: tournament.id,
          matchId: 'k7m2p9x4',
        }),
      ).rejects.toThrow('platform does not match');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses committing when fixture type changed after opening', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(quickSession('990006'));
      const bound = await manager.bindSessionRoom({
        sessionId: 'sess_quick',
        tournamentId: tournament.id,
        matchId: 'k7m2p9x4',
      });
      const updated = store.getTournament(tournament.id)!;
      updated.stages[0]!.matches[0] = {
        type: 'lobby',
        id: 'k7m2p9x4',
        groupId: null,
        refereeIds: [],
        scheduledAt: '2026-01-02T12:00:00.000Z',
        teamIds: [updated.teams[0]!.id],
        roomMode: 'head_to_head',
        result: { roomIds: [990006], activeRoomId: 990006, beatmaps: [] },
      };
      store.saveTournament(updated);

      await expect(manager.syncMatch(bound.id)).rejects.toThrow('match type no longer matches');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
