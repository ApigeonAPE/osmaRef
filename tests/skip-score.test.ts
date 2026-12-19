import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MappoolSlotSchema,
  MatchSessionSchema,
  PlayerScoreSchema,
  type MatchSession,
  type PlayerScore,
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
  const tournament = createEmptyTournament('Skip Cup');
  const stage = tournament.stages[0]!;
  stage.flow = { phases: [{ action: 'pick', countPerTeam: 1, order: 'abab' }], triggers: [] };
  stage.slots = [
    MappoolSlotSchema.parse({
      category: 'NM',
      beatmapId: 101,
      rulesetId: 0,
      freemod: false,
    }),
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

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-skip-'));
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
  return { dir, store, manager };
}

function playingSession(tournament: Tournament, matchKind: 'match' | 'lobby' = 'match') {
  return MatchSessionSchema.parse({
    id: 'sess_skip',
    tournamentId: tournament.id,
    matchId: 'k7m2p9x4',
    tournamentRevision: tournament.revision,
    matchName: 'Skip Cup',
    matchKind,
    teamOneId: String(tournament.teams[0]!.id),
    teamTwoId: String(tournament.teams[1]!.id),
    transport: 'irc',
    status: 'active',
    phase: 'playing',
    bestOf: 3,
    currentSlotLabel: 'NM',
    currentBeatmapId: 101,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

describe('skipping a beatmap score', () => {
  it('records the winner without player scores', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      store.saveSession(playingSession(tournament));

      const next = await manager.skipScore({
        sessionId: 'sess_skip',
        slotLabel: 'NM',
        winner: 'team_one',
      });

      expect(next.wins).toEqual({ team_one: 1, team_two: 0 });
      expect(next.currentSlotLabel).toBeNull();
      expect(next.results).toHaveLength(1);
      const result = next.results[0]!;
      expect(result.source).toBe('skip');
      expect(result.scores).toEqual([]);
      expect(result.winner).toBe('team_one');
      expect(result.teamMapScores).toEqual({ team_one: 1, team_two: 0 });
      expect(result.needsReview).toBe(false);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finishes the session at the required wins', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      store.saveSession(playingSession(tournament));

      await manager.skipScore({ sessionId: 'sess_skip', slotLabel: 'NM', winner: 'team_two' });
      const next = await manager.skipScore({
        sessionId: 'sess_skip',
        slotLabel: 'NM',
        winner: 'team_two',
      });

      expect(next.wins).toEqual({ team_one: 0, team_two: 2 });
      expect(next.status).toBe('finished');
      expect(next.phase).toBe('finished');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fires match_finished only on winning the tiebreaker and keeps it undoable', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      const stage = tournament.stages[0]!;
      stage.slots.push(
        MappoolSlotSchema.parse({ category: 'NM', beatmapId: 102, freemod: false }),
        MappoolSlotSchema.parse({ category: 'TB', beatmapId: 103, freemod: false }),
      );
      store.saveTournament(tournament);
      const first = playingSession(tournament);
      const sessionId = first.id;
      store.saveSession({
        ...first,
        currentSlotLabel: 'NM1',
        cursor: 1,
        firstTeamsSet: true,
        queue: (['team_one', 'team_two'] as const).map((side, i) => ({
          id: 'p' + i, kind: 'pick', stepId: 'p', side, index: 1, count: 1,
        })),
      });
      const dispatch = vi.fn();
      Object.assign(manager, { runAutomation: dispatch });
      const finishes = () => dispatch.mock.calls.filter((call) => call[2] === 'match_finished');
      await manager.skipScore({ sessionId, slotLabel: 'NM1', winner: 'team_one' });
      await manager.applyAction({ sessionId, slotLabel: 'NM2', teamId: first.teamTwoId, kind: 'pick' });
      const tied = await manager.skipScore({ sessionId, slotLabel: 'NM2', winner: 'team_two' });
      expect(tied).toMatchObject({ status: 'active', phase: 'tiebreaker' });
      expect(finishes()).toHaveLength(0);

      const selected = await manager.selectBeatmap({ sessionId, slotLabel: 'TB' });
      expect(selected.phase).toBe('playing');
      const finished = await manager.skipScore({ sessionId, slotLabel: 'TB', winner: 'team_two' });
      expect(finished.status).toBe('finished');
      expect(finishes()).toHaveLength(1);
      await manager.selectBeatmap({ sessionId, slotLabel: 'NM1' });
      await manager.selectBeatmap({ sessionId, slotLabel: 'NM2' });
      const undoneSelection = await manager.undo(sessionId);
      expect(undoneSelection).toMatchObject({
        status: 'finished',
        cursor: finished.cursor,
        results: finished.results,
        actions: finished.actions,
        wins: finished.wins,
        currentSlotLabel: null,
      });

      await manager.selectBeatmap({ sessionId, slotLabel: 'NM1' });
      const extraScored = await manager.skipScore({ sessionId, slotLabel: 'NM1', winner: 'team_two' });
      expect(finishes()).toHaveLength(1);
      expect(extraScored.results).toHaveLength(finished.results.length + 1);
      const undoneExtra = await manager.undo(sessionId);
      expect(undoneExtra).toMatchObject({
        status: 'finished',
        cursor: finished.cursor,
        results: finished.results,
        actions: finished.actions,
        wins: finished.wins,
      });

      await manager.selectBeatmap({ sessionId, slotLabel: 'NM1' });
      const reopened = await manager.adjustScore({ sessionId, side: 'team_two', delta: -1 });
      expect(reopened).toMatchObject({ status: 'active', phase: 'playing', currentSlotLabel: 'NM1' });
      const backToTiebreaker = await manager.undo(sessionId);
      expect(backToTiebreaker).toMatchObject({
        status: 'active',
        phase: 'tiebreaker',
        cursor: finished.cursor,
        results: finished.results,
        actions: finished.actions,
        currentSlotLabel: null,
      });

      store.saveSession(finished);
      const undone = await manager.undo(sessionId);
      expect(undone).toMatchObject({
        phase: 'tiebreaker', status: 'active', cursor: tied.cursor, results: tied.results,
        actions: tied.actions, wins: tied.wins,
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['review', 'tiebreaker'] as const)('resolves %s through a scoreboard correction', async (phase) => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = store.saveTournament(fixture());
      const first = playingSession(tournament);
      const sessionId = first.id;
      store.saveSession({
        ...first, phase, currentSlotLabel: null, currentBeatmapId: null,
        wins: { team_one: 1, team_two: phase === 'review' ? 0 : 1 },
      });
      const dispatch = vi.fn();
      Object.assign(manager, { runAutomation: dispatch });
      const next = await manager.adjustScore({ sessionId, side: 'team_one', delta: 1 });
      expect(next).toMatchObject({ phase: 'finished', status: 'finished' });
      await manager.adjustScore({ sessionId, side: 'team_one', delta: 1 });
      expect(dispatch.mock.calls.map((call) => call[2])).toEqual(['match_finished']);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('can be undone like a scored result', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      const session = playingSession(tournament);
      store.saveSession(
        MatchSessionSchema.parse({
          ...session,
          actions: [
            {
              id: 'a1',
              kind: 'pick',
              teamId: String(tournament.teams[0]!.id),
              slotLabel: 'NM',
              beatmapId: 101,
              byUserId: null,
              at: '2026-01-01T00:01:00.000Z',
            },
          ],
          cursor: 1,
        }),
      );

      await manager.skipScore({ sessionId: 'sess_skip', slotLabel: 'NM', winner: 'team_one' });
      const undone = await manager.undo('sess_skip');

      expect(undone.wins).toEqual({ team_one: 0, team_two: 0 });
      expect(undone.results).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a lobby and an unknown slot', async () => {
    const { dir, store, manager } = await setup();
    try {
      const tournament = fixture();
      store.saveTournament(tournament);
      store.saveSession(playingSession(tournament, 'lobby'));

      await expect(
        manager.skipScore({ sessionId: 'sess_skip', slotLabel: 'NM1', winner: 'team_one' }),
      ).rejects.toThrow('a lobby has no winner to record');

      store.saveSession(playingSession(tournament));
      await expect(
        manager.skipScore({ sessionId: 'sess_skip', slotLabel: 'XX9', winner: 'team_one' }),
      ).rejects.toThrow('unknown mappool slot');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('automatic score races', () => {
  async function pendingGame(transport: 'irc' | 'referee_hub', lobby = false) {
    const { dir, store, manager } = await setup();
    const tournament = store.saveTournament(fixture());
    const session = {
      ...playingSession(tournament, lobby ? 'lobby' : 'match'),
      transport,
      roomId: '900',
      firstTeamsSet: true,
      actions: [{
        id: 'a1', kind: 'pick' as const, teamId: '0', slotLabel: 'NM',
        beatmapId: 101, byUserId: null, at: '2026-01-01T00:01:00.000Z',
      }],
      cursor: 1,
      queue: [
        { id: 'q1', stepId: 'p', kind: 'pick' as const, side: 'team_one' as const, index: 1, count: 1 },
        { id: 'q2', stepId: 'p', kind: 'pick' as const, side: 'team_two' as const, index: 1, count: 1 },
      ],
    };
    store.saveSession(session);
    let resolve!: (scores: PlayerScore[]) => void;
    const scores = new Promise<PlayerScore[]>((done) => { resolve = done; });
    const internal = manager as unknown as {
      waitForMplinkScores: () => Promise<PlayerScore[]>;
      fetchScoresWithRetry: () => Promise<{ scores: PlayerScore[]; complete: boolean }>;
      handleIrcMatchFinished: (session: MatchSession) => Promise<void>;
      handleMatchCompleted: (transport: 'referee_hub', roomId: string, item: string) => Promise<void>;
      onTransportEvent: (kind: string, event: { type: string; roomId: string; playlistItemId: string | null }) => Promise<void>;
    };
    internal.waitForMplinkScores = () => scores;
    internal.fetchScoresWithRetry = async () => ({ scores: await scores, complete: true });
    const finish = () => transport === 'irc'
      ? internal.handleIrcMatchFinished(store.getSession(session.id)!)
      : internal.handleMatchCompleted(transport, '900', '42');
    const event = (type: string) => internal.onTransportEvent(transport, {
      type, roomId: '900', playlistItemId: transport === 'irc' ? null : '42',
    });
    const pending = finish();
    return {
      manager, session, finish, event,
      release: async () => {
        resolve([PlayerScoreSchema.parse({ userId: 1, username: 'R', score: 200 })]);
        await pending;
      },
      skip: () => manager.skipScore({ sessionId: session.id, slotLabel: 'NM', winner: 'team_one' }),
      current: () => store.getSession(session.id)!,
      close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); },
    };
  }

  it.each(['irc', 'referee_hub'] as const)('ignores %s scores after Skip Score', async (transport) => {
    const game = await pendingGame(transport);
    try {
      await game.skip();
      await game.release();
      expect(game.current().results.map((result) => result.source)).toEqual(['skip']);
      expect(game.current().wins.team_one).toBe(1);
      expect(game.current().status).toBe('active');
    } finally {
      game.close();
    }
  });

  it('ignores an undone pick even if the same slot is immediately picked again', async () => {
    const game = await pendingGame('irc');
    try {
      await game.manager.undo(game.session.id);
      await game.manager.applyAction({
        sessionId: game.session.id, kind: 'pick', teamId: game.session.teamOneId, slotLabel: 'NM',
      });
      await game.release();
      expect(game.current().results).toHaveLength(0);
      expect(game.current().currentSlotLabel).toBe('NM');
      await game.skip();
      expect(game.current().wins.team_one).toBe(1);
    } finally {
      game.close();
    }
  });

  it.each(['irc', 'referee_hub'] as const)('scores only the replay after a %s restart', async (transport) => {
    const game = await pendingGame(transport);
    try {
      await game.event('match_aborted');
      await game.event('match_started');
      await game.release();
      expect(game.current().results).toHaveLength(0);
      await game.finish();
      await expect(game.skip()).rejects.toThrow('no longer active');
      expect(game.current().results).toHaveLength(1);
    } finally {
      game.close();
    }
  });

  it('allows a lobby playlist item to be played again after a new start', async () => {
    const game = await pendingGame('referee_hub', true);
    try {
      await game.release();
      await game.manager.selectBeatmap({ sessionId: game.session.id, slotLabel: 'NM' });
      await game.finish();
      expect(game.current().results).toHaveLength(1);
      await game.event('match_started');
      await game.finish();
      expect(game.current().results).toHaveLength(2);
    } finally {
      game.close();
    }
  });
});
