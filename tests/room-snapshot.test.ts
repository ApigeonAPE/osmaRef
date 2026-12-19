import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MatchSessionSchema,
  PlayerScoreSchema,
  RoomSnapshotSchema,
  createEmptyTournament,
  isRoomOpen,
  type DesktopEvent,
  type Tournament,
} from '@osmaref/contracts';
import { closeRoomSession, reopenRoomSession } from '@osmaref/domain';
import { ConnectionManager } from '../apps/desktop/src/main/connections';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

function fixture(): Tournament {
  const tournament = createEmptyTournament('Snapshot Cup');
  const stage = tournament.stages[0]!;
  stage.flow = { phases: [{ action: 'pick', countPerTeam: 1, order: 'abab' }], triggers: [] };
  stage.slots = [
    {
      category: 'NM',
      beatmapId: 1111,
      rulesetId: 0,
      requiredMods: [],
      freemod: false,
      beatmap: null,
    },
    {
      category: 'NM',
      beatmapId: 2222,
      rulesetId: 0,
      requiredMods: [],
      freemod: false,
      beatmap: null,
    },
  ];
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

function sessionFor(tournament: Tournament) {
  return MatchSessionSchema.parse({
    id: 'sess_snapshot',
    tournamentId: tournament.id,
    matchId: 'k7m2p9x4',
    tournamentRevision: tournament.revision,
    matchName: 'Snapshot Cup / k7m2p9x4',
    matchKind: 'match',
    teamOneId: String(tournament.teams[0]!.id),
    teamTwoId: String(tournament.teams[1]!.id),
    transport: 'irc',
    status: 'active',
    bestOf: 3,
    roomId: '900',
    roomName: 'osu! room',
    configSnapshot: tournament,
    firstTeamsSet: true,
    currentSlotLabel: 'NM1',
    currentBeatmapId: 1111,
    cursor: 1,
    phase: 'playing',
    actions: [
      {
        id: 'a1',
        kind: 'pick',
        teamId: String(tournament.teams[0]!.id),
        slotLabel: 'NM1',
        beatmapId: 1111,
        byUserId: 1000,
        at: '2026-01-01T00:00:00.000Z',
      },
    ],
    queue: [
      { id: 'q1', stepId: 'step_1', kind: 'pick', side: 'team_one', index: 1, count: 1 },
      { id: 'q2', stepId: 'step_2', kind: 'pick', side: 'team_two', index: 1, count: 1 },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-snapshot-'));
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
  const manager = new ConnectionManager({
    store,
    settings,
    winby: new WinByStore(dir),
    server: { osu: {} } as unknown as ServerClient,
    logger,
    emit: (event) => emitted.push(event),
  });
  return { dir, store, manager, emitted };
}

async function finishMatch(manager: ConnectionManager) {
  const sessionId = 'sess_snapshot';
  const first = await manager.skipScore({ sessionId, slotLabel: 'NM1', winner: 'team_one' });
  await manager.applyAction({ sessionId, kind: 'pick', teamId: first.teamTwoId, slotLabel: 'NM2' });
  return manager.skipScore({ sessionId, slotLabel: 'NM2', winner: 'team_one' });
}

describe('room snapshots', () => {
  it('records a map in the snapshot without touching the tournament', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));

      const after = await manager.skipScore({
        sessionId: 'sess_snapshot',
        slotLabel: 'NM1',
        winner: 'team_one',
      });

      const snapshotMatch = after.configSnapshot!.stages[0]!.matches[0]!;
      expect(snapshotMatch.type).toBe('match');
      if (snapshotMatch.type !== 'match') throw new Error('expected match fixture');
      expect(snapshotMatch.result.scoreRed).toBe(1);
      expect(snapshotMatch.result.activeRoomId).toBe(900);
      expect(snapshotMatch.result.roomIds).toEqual([900]);
      expect(after.committedAt).toBeNull();

      const stored = store.getTournament(tournament.id)!;
      const storedMatch = stored.stages[0]!.matches[0]!;
      expect(storedMatch.type).toBe('match');
      if (storedMatch.type !== 'match') throw new Error('expected match fixture');
      expect(storedMatch.result.scoreRed).toBe(0);
      expect(storedMatch.result.roomIds).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the tournament alone until the result is synced', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));

      const finished = await finishMatch(manager);

      expect(finished.status).toBe('finished');
      expect(finished.committedAt).toBeNull();
      const storedMatch = store.getTournament(tournament.id)!.stages[0]!.matches[0]!;
      expect(storedMatch.type).toBe('match');
      if (storedMatch.type !== 'match') throw new Error('expected match fixture');
      expect(storedMatch.result.scoreRed).toBe(0);

      const synced = await manager.syncMatch('sess_snapshot');
      expect(synced.committedAt).not.toBeNull();
      const syncedMatch = store.getTournament(tournament.id)!.stages[0]!.matches[0]!;
      expect(syncedMatch.type).toBe('match');
      if (syncedMatch.type !== 'match') throw new Error('expected match fixture');
      expect(syncedMatch.result.scoreRed).toBe(2);
      expect(syncedMatch.result.scoreBlue).toBe(0);
      expect(syncedMatch.result.activeRoomId).toBe(900);
      expect(syncedMatch.result.beatmaps).toHaveLength(2);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects failed writes without a commit event and lets the referee retry', async () => {
    const { dir, store, manager } = await setup();
    try {
      const session = sessionFor(store.saveTournament(fixture()));
      store.saveSession(session);
      await finishMatch(manager);
      vi.spyOn(store, 'saveTournament').mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      await expect(manager.syncMatch(session.id)).rejects.toThrow('disk full');
      expect(store.getSession(session.id)!.committedAt).toBeNull();
      expect(store.listEvents(session.id).some((event) => event.type === 'result_committed')).toBe(false);
      expect((await manager.syncMatch(session.id)).committedAt).not.toBeNull();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires a stored tournament and match except for quick rooms', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      const session = sessionFor(tournament);
      store.saveSession(session);
      await expect(manager.syncMatch(session.id)).rejects.toThrow('tournament not found');
      tournament.stages[0]!.matches = [];
      store.saveTournament(tournament);
      await expect(manager.syncMatch(session.id)).rejects.toThrow('match not found');
      store.saveSession({ ...session, tournamentId: 'adhoc_test' });
      expect((await manager.syncMatch(session.id)).committedAt).toBeNull();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refreshes the last map when only a player score changed', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));
      const session = await finishMatch(manager);
      const score = PlayerScoreSchema.parse({ userId: 1, username: 'Red', score: 200 });
      session.results[1]!.scores = [score];
      store.saveSession(session);
      const synced = await manager.syncMatch(session.id);
      synced.results[1]!.scores[0]!.score = 250;
      store.saveSession(synced);
      await manager.syncMatch(session.id);
      const result = store.getTournament(tournament.id)!.stages[0]!.matches[0]!.result;
      expect(result.beatmaps[1]!.scores[0]!.score).toBe(250);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves MP edits after opening, including removal of the session room', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      const input = { tournamentId: tournament.id, matchId: 'k7m2p9x4' };
      const result = () => store.getTournament(tournament.id)!.stages[0]!.matches[0]!.result;
      Object.assign(manager, {
        irc: {
          createRoom: async () => RoomSnapshotSchema.parse({
            roomId: '900', name: 'Snapshot Cup', updatedAt: new Date().toISOString(),
          }),
        },
      });
      const session = await manager.openRoom(input);
      expect(result().roomIds).toEqual([900]);
      await manager.addRoomLink({ ...input, roomId: 901 });
      await manager.syncMatch(session.id);
      expect(result()).toMatchObject({ roomIds: [900, 901], activeRoomId: 901 });
      await manager.removeRoomLink({ ...input, roomId: 900 });
      await manager.syncMatch(session.id);
      expect(result()).toMatchObject({ roomIds: [901], activeRoomId: 901 });
      await manager.removeRoomLink({ ...input, roomId: 901 });
      await manager.syncMatch(session.id);
      expect(result()).toMatchObject({ roomIds: [], activeRoomId: null });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-commits the tournament after an undo of a synced result', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));

      await finishMatch(manager);
      await manager.syncMatch('sess_snapshot');
      const beforeMatch = store.getTournament(tournament.id)!.stages[0]!.matches[0]!;
      expect(beforeMatch.type).toBe('match');
      if (beforeMatch.type !== 'match') throw new Error('expected match fixture');
      expect(beforeMatch.result.scoreRed).toBe(2);

      const undone = await manager.undo('sess_snapshot');
      expect(undone.wins.team_one).toBe(1);
      const afterMatch = store.getTournament(tournament.id)!.stages[0]!.matches[0]!;
      expect(afterMatch.type).toBe('match');
      if (afterMatch.type !== 'match') throw new Error('expected match fixture');
      expect(afterMatch.result.scoreRed).toBe(1);
      expect(afterMatch.result.beatmaps).toHaveLength(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an undo pending when automatic re-sync fails', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      const session = sessionFor(tournament);
      store.saveSession(session);
      await finishMatch(manager);
      await manager.syncMatch(session.id);
      vi.spyOn(store, 'saveTournament').mockImplementationOnce(() => {
        throw new Error('disk full');
      });
      const undone = await manager.undo(session.id);
      expect(undone.wins.team_one).toBe(1);
      expect(store.getSession(session.id)!.committedAt).toBeNull();
      await manager.syncMatch(session.id);
      const afterMatch = store.getTournament(tournament.id)!.stages[0]!.matches[0]!;
      expect(afterMatch.type).toBe('match');
      if (afterMatch.type !== 'match') throw new Error('expected match fixture');
      expect(afterMatch.result.scoreRed).toBe(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the session object alone when nothing changed', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));
      const session = store.getSession('sess_snapshot')!;
      const project = (
        manager as unknown as { updateSnapshotResult(value: typeof session): typeof session }
      ).updateSnapshotResult.bind(manager);
      const projected = project(session);
      expect(project(projected)).toBe(projected);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marks a finished room closed without restoring it or blocking removal', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      store.saveSession(sessionFor(tournament));

      const finished = await finishMatch(manager);
      expect(finished.status).toBe('finished');
      expect(finished.closedAt).toBeNull();
      expect(isRoomOpen(finished)).toBe(true);
      expect(manager.getAppState().rooms.map((entry) => entry.sessionId)).toEqual(['sess_snapshot']);

      await manager.closeSession('sess_snapshot');
      const closed = store.getSession('sess_snapshot')!;
      expect(closed.status).toBe('finished');
      expect(closed.closedAt).not.toBeNull();
      expect(isRoomOpen(closed)).toBe(false);
      expect(manager.getAppState().rooms).toEqual([]);

      // Reconnecting must not rejoin a finished room that was already closed.
      const joinRoom = vi.fn();
      (manager as unknown as { irc: { joinRoom: typeof joinRoom } }).irc = { joinRoom };
      await (manager as unknown as { restoreRooms(kind: 'irc'): Promise<void> }).restoreRooms('irc');
      expect(joinRoom).not.toHaveBeenCalled();

      await expect(manager.undo('sess_snapshot')).rejects.toThrow(/cannot undo/i);
      await manager.removeSession('sess_snapshot');
      expect(store.getSession('sess_snapshot')).toBeNull();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clears closedAt when reopening a closed non-finished session', () => {
    const tournament = fixture();
    const active = sessionFor(tournament);
    const closed = closeRoomSession(active, '2026-01-01T00:05:00.000Z');
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toBe('2026-01-01T00:05:00.000Z');
    expect(isRoomOpen(closed)).toBe(false);

    const reopened = reopenRoomSession(closed, '2026-01-01T00:10:00.000Z');
    expect(reopened.status).toBe('active');
    expect(reopened.closedAt).toBeNull();
    expect(isRoomOpen(reopened)).toBe(true);
  });
});
