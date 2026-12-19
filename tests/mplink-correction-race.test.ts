import { expect, it, vi } from 'vitest';
import { BeatmapResultSchema, MatchSessionSchema, createEmptyTournament } from '@osmaref/contracts';
import { ConnectionManager } from '../apps/desktop/src/main/connections';

it.each(['new result', 'manual edit', 'undo'])(
  'preserves changes made during an mplink lookup (%s)',
  async (change) => {
    const now = '2026-01-01T00:00:00.000Z';
    const tournament = createEmptyTournament('Cup');
    const stage = tournament.stages[0]!;
    stage.slots = [
      {
        category: 'NM', beatmapId: 111, beatmap: null,
        rulesetId: null, requiredMods: [], freemod: false,
      },
      {
        category: 'NM', beatmapId: 112, beatmap: null,
        rulesetId: null, requiredMods: [], freemod: false,
      },
    ];
    stage.matches.push({
      id: 'k7m2p9x4', type: 'match', groupId: null, teamRedId: 0, teamBlueId: 1,
      refereeIds: [], scheduledAt: now, roomMode: 'team_versus',
      result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
    });
    const first = BeatmapResultSchema.parse({
      id: 'first', slotLabel: 'NM1', beatmapId: 111, source: 'irc',
      recordedAt: now, scores: [{ userId: 10, score: 100 }],
    });
    const second = BeatmapResultSchema.parse({
      id: 'second', slotLabel: 'NM2', beatmapId: 112, source: 'manual', recordedAt: now,
    });
    const manual = { ...first, source: 'manual' as const };
    let current = MatchSessionSchema.parse({
      id: 's', tournamentId: tournament.id, matchId: 'k7m2p9x4', tournamentRevision: 1,
      matchName: 'A vs B', teamOneId: '0', teamTwoId: '1',
      transport: 'irc', status: 'active', bestOf: 5, createdAt: now, updatedAt: now,
      results: [first],
    });
    let resolveLookup!: (scores: typeof first.scores) => void;
    const lookup = new Promise<typeof first.scores>((resolve) => { resolveLookup = resolve; });
    const manager = Object.assign(Object.create(ConnectionManager.prototype), {
      settings: { get: () => ({ autoFetchMplinkScores: true }) },
      mplinkCorrections: new Set(),
      snapshots: new Map(),
      store: { getSession: () => current },
      tournamentForSession: () => tournament,
      winby: { get: () => undefined },
      mplinkScores: () => lookup,
      updateSnapshotResult: (state: typeof current) => state,
      persistSession: (state: typeof current) => { current = state; },
      appendEvent: vi.fn(),
      emit: vi.fn(),
      emiteSystemChat: vi.fn(),
      diagnose: vi.fn(),
    }) as { correctIrcResultWithMplink(sessionId: string, resultId: string): Promise<void> };

    const pending = manager.correctIrcResultWithMplink('s', 'first');
    const updatedResults = {
      'new result': [first, second],
      'manual edit': [manual],
      undo: [],
    }[change]!;
    current = { ...current, results: updatedResults };
    resolveLookup(first.scores.map((score) => ({ ...score, score: 250 })));
    await pending;

    if (change === 'new result') {
      expect(current.results.map((result) => result.id)).toEqual(['first', 'second']);
      expect(current.results[0]?.scores[0]?.score).toBe(250);
    } else {
      expect(current.results).toEqual(updatedResults);
    }
  },
);

it('does not re-run match_finished automation when a match finished during mplink lookup', async () => {
  const now = '2026-01-01T00:00:00.000Z';
  const tournament = createEmptyTournament('Cup');
  const stage = tournament.stages[0]!;
  stage.slots = [{
    category: 'NM', beatmapId: 111, beatmap: null,
    rulesetId: null, requiredMods: [], freemod: false,
  }];
  stage.matches.push({
    id: 'k7m2p9x4', type: 'match', groupId: null, teamRedId: 0, teamBlueId: 1,
    refereeIds: [], scheduledAt: now, roomMode: 'team_versus',
    result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
  });
  const first = BeatmapResultSchema.parse({
    id: 'first', slotLabel: 'NM', beatmapId: 111, source: 'irc',
    recordedAt: now, scores: [{ userId: 10, score: 100 }],
  });
  let current = MatchSessionSchema.parse({
    id: 's', tournamentId: tournament.id, matchId: 'k7m2p9x4', tournamentRevision: 1,
    matchName: 'A vs B', teamOneId: '0', teamTwoId: '1',
    transport: 'irc', status: 'active', bestOf: 5, createdAt: now, updatedAt: now,
    results: [first],
  });
  let resolveLookup!: (scores: typeof first.scores) => void;
  const lookup = new Promise<typeof first.scores>((resolve) => { resolveLookup = resolve; });
  const runAutomation = vi.fn();
  const manager = Object.assign(Object.create(ConnectionManager.prototype), {
    settings: { get: () => ({ autoFetchMplinkScores: true }) },
    mplinkCorrections: new Set(),
    snapshots: new Map(),
    store: { getSession: () => current },
    tournamentForSession: () => tournament,
    winby: { get: () => undefined },
    mplinkScores: () => lookup,
    updateSnapshotResult: (state: typeof current) => state,
    persistSession: (state: typeof current) => { current = state; },
    appendEvent: vi.fn(),
    emit: vi.fn(),
    emiteSystemChat: vi.fn(),
    runAutomation,
    diagnose: vi.fn(),
  }) as { correctIrcResultWithMplink(sessionId: string, resultId: string): Promise<void> };

  const pending = manager.correctIrcResultWithMplink('s', 'first');
  current = {
    ...current, status: 'finished', phase: 'finished', committedAt: now,
    wins: { team_one: 3, team_two: 0 },
  };
  resolveLookup(first.scores.map((score) => ({ ...score, score: 250 })));
  await pending;

  expect(current.results[0]?.scores[0]?.score).toBe(250);
  expect(current).toMatchObject({ status: 'finished', committedAt: null });
  expect(runAutomation).not.toHaveBeenCalled();
});

it('does not evaluate Win-by or set winner/needsReview when correcting a lobby session', async () => {
  const now = '2026-01-01T00:00:00.000Z';
  const tournament = createEmptyTournament('Lobby Cup');
  const stage = tournament.stages[0]!;
  stage.flow = null;
  stage.slots = [{
    category: 'NM', beatmapId: 111, beatmap: null,
    rulesetId: null, requiredMods: [], freemod: false,
  }];
  stage.matches.push({
    id: 'l0b1y2z3', type: 'lobby', groupId: null, teamIds: [0],
    refereeIds: [], scheduledAt: now, roomMode: 'head_to_head',
    result: { roomIds: [], activeRoomId: null, beatmaps: [] },
  });
  const first = BeatmapResultSchema.parse({
    id: 'first', slotLabel: 'NM', beatmapId: 111, source: 'irc',
    recordedAt: now, scores: [{ userId: 10, score: 100 }],
  });
  let current = MatchSessionSchema.parse({
    id: 's_lobby', tournamentId: tournament.id, matchId: 'l0b1y2z3', tournamentRevision: 1,
    matchName: 'Lobby', matchKind: 'lobby', participantIds: ['0'], teamOneId: '0', teamTwoId: '0',
    transport: 'irc', status: 'active', bestOf: 1, createdAt: now, updatedAt: now,
    results: [first],
  });
  const manager = Object.assign(Object.create(ConnectionManager.prototype), {
    settings: { get: () => ({ autoFetchMplinkScores: true }) },
    mplinkCorrections: new Set<string>(),
    snapshots: new Map(),
    store: { getSession: () => current },
    tournamentForSession: () => tournament,
    winby: { get: () => undefined },
    mplinkScores: async () => first.scores.map((score) => ({ ...score, score: 300 })),
    updateSnapshotResult: (state: typeof current) => state,
    persistSession: (state: typeof current) => { current = state; },
    appendEvent: vi.fn(),
    emit: vi.fn(),
    emiteSystemChat: vi.fn(),
    runAutomation: vi.fn(),
    diagnose: vi.fn(),
  }) as { correctIrcResultWithMplink(sessionId: string, resultId: string): Promise<void> };

  await manager.correctIrcResultWithMplink('s_lobby', 'first');
  expect(current.results[0]?.scores[0]?.score).toBe(300);
  expect(current.results[0]?.winner).toBeNull();
  expect(current.results[0]?.winByRuleId).toBeNull();
  expect(current.wins).toEqual({ team_one: 0, team_two: 0 });
  expect(current.needsReview).toEqual([]);
});
