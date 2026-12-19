import { describe, expect, it } from 'vitest';
import {
  applyAction,
  adjustWins,
  amendResult,
  closeRoomSession,
  createSession,
  captureMatchPlayers,
  setFirstTeams,
  recordResult,
  reopenRoomSession,
  undoLast,
  DomainError,
  buildActionQueue,
  renderTemplate,
  protectedSlotLabels,
  resolveOutcome,
  usedSlotLabels,
} from '@osmaref/domain';
import {
  MatchSessionSchema,
  requiredWins,
  type BeatmapResult,
  type CreateSessionInput,
  type MatchFlow,
} from '@osmaref/contracts';

const TEAM_ONE = 'team_red';
const TEAM_TWO = 'team_blue';

const flow: MatchFlow = {
  phases: [
    {
      action: 'ban',
      countPerTeam: 1,
      order: 'abab',
    },
    {
      action: 'pick',
      countPerTeam: 1,
      order: 'abab',
    },
  ],
  triggers: [],
};

function session(bestOf = 3) {
  const input: CreateSessionInput = {
    id: 'session_1',
    tournamentId: 't1',
    matchId: 'm1',
    matchName: 'A vs B',
    teamOneId: TEAM_ONE,
    teamTwoId: TEAM_TWO,
    tournamentRevision: 1,
    rulesetId: 0,
    matchType: 'team_versus',
    transport: 'referee_hub',
    bestOf,
    now: '2026-01-01T00:00:00.000Z',
  };
  return createSession(input, flow);
}

function at(second: number): string {
  return `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`;
}

function result(winner: 'team_one' | 'team_two', slot: string, second: number): BeatmapResult {
  return {
    id: `${slot}-${second}`,
    slotLabel: slot,
    beatmapId: 100 + second,
    scores: [],
    winner,
    winByRuleId: null,
    teamMapScores: {
      team_one: winner === 'team_one' ? 1000 : 500,
      team_two: winner === 'team_two' ? 1000 : 500,
    },
    source: 'manual',
    recordedAt: at(second),
    needsReview: false,
  };
}

describe('flow expansion', () => {
  it('alternates both teams for every phase', () => {
    const queue = buildActionQueue(flow, TEAM_ONE, TEAM_TWO);
    expect(queue.slice(0, 2).map((action) => action.side)).toEqual(['team_one', 'team_two']);
    expect(queue[0]?.kind).toBe('ban');
    expect(queue[2]?.kind).toBe('pick');
  });

  it('expands pick phases from their phase count', () => {
    const queue = buildActionQueue(flow, TEAM_ONE, TEAM_TWO);
    const picks = queue.filter((action) => action.kind === 'pick');
    expect(picks).toHaveLength(2);
    expect(picks[0]?.count).toBe(1);
    expect(picks.map((action) => action.side)).toEqual(['team_one', 'team_two']);
  });

  it('uses the phase ban count for every team', () => {
    const queue = buildActionQueue(
      {
        phases: [
          {
            action: 'ban',
            countPerTeam: 2,
            order: 'abab',
          },
        ],
        triggers: [],
      },
      TEAM_ONE,
      TEAM_TWO,
    );
    expect(queue.filter((action) => action.kind === 'ban')).toHaveLength(4);
    expect(queue[0]?.count).toBe(2);
  });

  it('supports per-team counts and AABB ordering', () => {
    const queue = buildActionQueue(
      {
        phases: [
          {
            action: 'protect',
            countPerTeam: 2,
            order: 'aabb',
          },
        ],
        triggers: [],
      },
      TEAM_ONE,
      TEAM_TWO,
    );
    expect(queue.map((action) => action.side)).toEqual([
      'team_one',
      'team_one',
      'team_two',
      'team_two',
    ]);
  });

  it('supports ABBA ordering', () => {
    const queue = buildActionQueue(
      {
        phases: [
          {
            action: 'protect',
            countPerTeam: 3,
            order: 'abba',
          },
        ],
        triggers: [],
      },
      TEAM_ONE,
      TEAM_TWO,
    );
    expect(queue.map((action) => action.side)).toEqual([
      'team_one',
      'team_two',
      'team_two',
      'team_one',
      'team_one',
      'team_two',
    ]);
  });
});

describe('match state machine', () => {
  it('captures room slots and teams when a map starts', () => {
    const captured = captureMatchPlayers(
      session(),
      [
        {
          userId: 1,
          username: 'Player_One',
          mods: [],
          team: 'red',
          slot: 0,
          status: 'ready',
        },
        {
          userId: 2,
          username: 'Player_Two',
          mods: [],
          team: 'blue',
          slot: 1,
          status: 'playing',
        },
      ],
      at(1),
    );
    expect(captured.matchPlayers).toEqual([
      { userId: 1, username: 'Player_One', slot: 0, team: 'red' },
      { userId: 2, username: 'Player_Two', slot: 1, team: 'blue' },
    ]);
  });

  it('replaces a recorded result and recomputes totals', () => {
    const first = recordResult(session(), result('team_one', 'NM1', 1));
    const corrected = {
      ...first.results[0]!,
      winner: 'team_two' as const,
      teamMapScores: { team_one: 400, team_two: 500 },
      scores: [],
    };
    const next = amendResult(first, corrected.id, corrected, at(2));
    expect(next.results).toHaveLength(1);
    expect(next.results[0]).toEqual(corrected);
    expect(next.wins).toEqual({ team_one: 0, team_two: 1 });
  });

  it('finishes and resumes a BO5 when the third result changes winner', () => {
    const one = recordResult(session(5), result('team_one', 'NM1', 1));
    const two = recordResult(one, result('team_one', 'NM2', 2));
    const third = result('team_two', 'NM3', 3);
    const active = recordResult(two, third);
    const corrected = amendResult(active, third.id, result('team_one', 'NM3', 3));
    expect(corrected).toMatchObject({
      status: 'finished', phase: 'finished', wins: { team_one: 3, team_two: 0 },
    });
    expect(amendResult(corrected, third.id, third)).toEqual(active);

    for (const state of [active, corrected]) {
      const closed = closeRoomSession(state, at(4));
      const changed = amendResult(closed, third.id, state === active ? corrected.results[2]! : third);
      expect(changed).toMatchObject({
        status: closed.status, phase: closed.phase, closedAt: at(4),
      });
    }
  });

  it('preserves subsequent picks and results and flags a changed winner for review', () => {
    const first = result('team_one', 'NM1', 1);
    const second = result('team_two', 'NM2', 2);
    const state = recordResult(recordResult(session(5), first), second);
    const playing = MatchSessionSchema.parse({
      ...state, phase: 'playing', currentSlotLabel: 'NM3', currentBeatmapId: 103,
    });
    const changed = amendResult(playing, first.id, result('team_two', 'NM1', 1));
    expect(changed.results[1]).toEqual(second);
    expect(changed).toMatchObject({
      phase: 'playing', currentSlotLabel: 'NM3', currentBeatmapId: 103, queue: state.queue,
    });
    expect(changed.needsReview.join(' ')).toMatch(/NM1: winner changed/);
  });

  it('rejects amending a result that was never recorded', () => {
    expect(() => amendResult(session(), 'missing', result('team_one', 'NM1', 1))).toThrowError(
      DomainError,
    );
  });

  it('records a result without a pick for playlist-driven rooms', () => {
    const state = recordResult(session(), result('team_one', 'NM1', 1));
    expect(state.results).toHaveLength(1);
    expect(state.wins.team_one).toBe(1);
  });

  it('records lobby results without wins, review, or finishing', () => {
    const lobby = MatchSessionSchema.parse({
      ...session(3),
      id: 'session_lobby',
      matchKind: 'lobby',
      participantIds: [TEAM_ONE, TEAM_TWO, 'team_third'],
      currentSlotLabel: 'HB1',
      currentBeatmapId: 5,
      phase: 'lobby',
    });
    const lobbyResult = {
      ...result('team_one', 'HB1', 1),
      winner: null,
      teamMapScores: { team_one: null, team_two: null },
    };
    const once = recordResult(lobby, lobbyResult);
    expect(once.results).toHaveLength(1);
    expect(once.wins).toEqual({ team_one: 0, team_two: 0 });
    expect(once.needsReview).toEqual([]);
    expect(once.status).toBe('active');
    expect(once.currentSlotLabel).toBeNull();
    expect(once.currentBeatmapId).toBeNull();

    const twice = recordResult(once, { ...lobbyResult, id: 'HB1-2' });
    expect(twice.results).toHaveLength(2);
    expect(twice.status).toBe('active');
  });

  it('keeps the selected slot when a delayed result is recorded', () => {
    const active = MatchSessionSchema.parse({
      ...session(3),
      currentSlotLabel: 'NM2',
      currentBeatmapId: 22,
      phase: 'playing',
    });
    const next = recordResult(active, result('team_one', 'NM1', 1));
    expect(next.currentSlotLabel).toBe('NM2');
    expect(next.currentBeatmapId).toBe(22);
  });

  it('clears the slot only when its own result is recorded', () => {
    const active = MatchSessionSchema.parse({
      ...session(3),
      currentSlotLabel: 'NM1',
      currentBeatmapId: 101,
      phase: 'playing',
    });
    const next = recordResult(active, result('team_one', 'NM1', 1));
    expect(next.currentSlotLabel).toBeNull();
    expect(next.currentBeatmapId).toBeNull();
  });

  it('keeps the lobby selection when a delayed lobby result is recorded', () => {
    const lobby = MatchSessionSchema.parse({
      ...session(3),
      id: 'session_lobby_keep',
      matchKind: 'lobby',
      currentSlotLabel: 'HB2',
      currentBeatmapId: 9,
      phase: 'playing',
    });
    const kept = recordResult(lobby, {
      ...result('team_one', 'HB1', 1),
      winner: null,
      teamMapScores: { team_one: null, team_two: null },
    });
    expect(kept.currentSlotLabel).toBe('HB2');
    expect(kept.currentBeatmapId).toBe(9);
    expect(kept.phase).toBe('playing');

    const cleared = recordResult(lobby, {
      ...result('team_one', 'HB2', 2),
      winner: null,
      teamMapScores: { team_one: null, team_two: null },
    });
    expect(cleared.currentSlotLabel).toBeNull();
    expect(cleared.phase).toBe('lobby');
  });

  it('never blocks recording another result for the same slot', () => {
    const first = recordResult(session(), result('team_one', 'NM1', 1));
    const second = recordResult(first, result('team_two', 'NM1', 2));
    expect(second.results).toHaveLength(2);
    expect(second.wins).toEqual({ team_one: 1, team_two: 1 });
  });

  it('rejects an action from the wrong team', () => {
    const state = session();
    expect(() =>
      applyAction(state, {
        kind: 'ban',
        teamId: TEAM_TWO,
        slotLabel: 'NM1',
        beatmapId: 1,
        byUserId: 2,
        at: at(1),
      }),
    ).toThrowError(DomainError);
  });

  it('rejects the wrong action kind', () => {
    const state = session();
    expect(() =>
      applyAction(state, {
        kind: 'pick',
        teamId: TEAM_ONE,
        slotLabel: 'NM1',
        beatmapId: 1,
        byUserId: 1,
        at: at(1),
      }),
    ).toThrow(/expected ban/);
  });

  it('runs a best-of-three', () => {
    let state = session(3);
    expect(requiredWins(3)).toBe(2);

    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'DT1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_TWO,
      slotLabel: 'DT2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });

    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(3),
    });
    expect(state.phase).toBe('playing');
    state = recordResult(state, result('team_one', 'NM1', 4));
    expect(state.wins).toEqual({ team_one: 1, team_two: 0 });
    expect(state.phase).toBe('pick');

    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_TWO,
      slotLabel: 'NM2',
      beatmapId: 12,
      byUserId: 2,
      at: at(5),
    });
    state = recordResult(state, result('team_two', 'NM2', 6));
    expect(state.wins).toEqual({ team_one: 1, team_two: 1 });
    expect(state).toMatchObject({ status: 'active', phase: 'tiebreaker', needsReview: [] });
  });

  it('requires a result before the next action', () => {
    let state = session(3);
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'DT1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_TWO,
      slotLabel: 'DT2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(3),
    });
    expect(() =>
      applyAction(state, {
        kind: 'pick',
        teamId: TEAM_TWO,
        slotLabel: 'NM2',
        beatmapId: 12,
        byUserId: 2,
        at: at(4),
      }),
    ).toThrow(/record a result/);
  });

  it('rejects a reused slot', () => {
    let state = session(3);
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'DT1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_TWO,
      slotLabel: 'DT2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(3),
    });
    state = recordResult(state, result('team_one', 'NM1', 4));
    expect(() =>
      applyAction(state, {
        kind: 'pick',
        teamId: TEAM_TWO,
        slotLabel: 'dt1',
        beatmapId: 11,
        byUserId: 2,
        at: at(5),
      }),
    ).toThrow(/already been used/);
  });

  it('does not award a point for a tie and flags the result', () => {
    const tie: BeatmapResult = {
      id: 'NM1-tie',
      slotLabel: 'NM1',
      beatmapId: 11,
      scores: [],
      winner: null,
      winByRuleId: 'builtin:higher-score',
      teamMapScores: { team_one: 1000, team_two: 1000 },
      source: 'manual',
      recordedAt: at(4),
      needsReview: true,
    };
    let state = session(1);
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'DT1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_TWO,
      slotLabel: 'DT2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(3),
    });
    state = recordResult(state, tie);
    expect(state.wins).toEqual({ team_one: 0, team_two: 0 });
    expect(state.needsReview.length).toBeGreaterThan(0);
  });

  it('undoes the last pick and its result', () => {
    let state = session(3);
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'DT1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_TWO,
      slotLabel: 'DT2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(3),
    });
    state = recordResult(state, result('team_one', 'NM1', 4));
    expect(state.wins.team_one).toBe(1);

    const adjusted = adjustWins(state, 'team_one', -1, at(5));
    expect(undoLast(adjusted, at(6)).wins.team_one).toBe(0);

    state = undoLast(state, at(5));
    expect(state.wins).toEqual({ team_one: 0, team_two: 0 });
    expect(state.results).toHaveLength(0);
    expect(state.actions).toHaveLength(2);
    expect(state.phase).toBe('pick');
    expect(state.currentSlotLabel).toBeNull();
  });

  it('keeps a closed or aborted session out of active when undoing', () => {
    let state = session(3);
    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });

    const closed = closeRoomSession(state, at(2));
    const undoneClosed = undoLast(closed, at(3));
    expect(undoneClosed.status).toBe('closed');
    expect(undoneClosed.phase).toBe(closed.phase);

    const aborted = MatchSessionSchema.parse({ ...state, status: 'aborted', phase: 'aborted' });
    const undoneAborted = undoLast(aborted, at(4));
    expect(undoneAborted.status).toBe('aborted');
    expect(undoneAborted.phase).toBe('aborted');
  });

  it('ends with a review flag when the flow runs out before the target', () => {
    const shortFlow: MatchFlow = {
      phases: [
        {
          action: 'pick',
          countPerTeam: 1,
          order: 'abab',
        },
      ],
      triggers: [],
    };
    let state = createSession(
      {
        id: 's',
        tournamentId: 't',
        matchId: 'm',
        matchName: 'm',
        teamOneId: TEAM_ONE,
        teamTwoId: TEAM_TWO,
        tournamentRevision: 1,
        rulesetId: 0,
        matchType: 'team_versus',
        transport: 'referee_hub',
        bestOf: 1,
        now: at(0),
      },
      shortFlow,
    );
    // One pick per team: both actions must be consumed before the flow ends.
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    state = recordResult(state, {
      ...result('team_one', 'NM1', 2),
      winner: null,
      teamMapScores: { team_one: 0, team_two: 0 },
    });
    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_TWO,
      slotLabel: 'NM2',
      beatmapId: 2,
      byUserId: 2,
      at: at(3),
    });
    state = recordResult(state, {
      ...result('team_two', 'NM2', 4),
      winner: null,
      teamMapScores: { team_one: 0, team_two: 0 },
    });
    expect(state).toMatchObject({ status: 'active', phase: 'review' });
    expect(state.needsReview.join(' ')).toMatch(/flow ended/);
    state = recordResult(state, result('team_one', 'TB', 5));
    expect(state).toMatchObject({ status: 'finished', phase: 'finished', needsReview: [] });
  });
});

describe('protect', () => {
  it('treats protect as protection, not as a consumed map', () => {
    const protectFlow: MatchFlow = {
      phases: [
        {
          action: 'protect',
          countPerTeam: 1,
          order: 'abab',
        },
        {
          action: 'ban',
          countPerTeam: 1,
          order: 'abab',
        },
        {
          action: 'pick',
          countPerTeam: 1,
          order: 'abab',
        },
      ],
      triggers: [],
    };
    let state = createSession(
      {
        id: 'protect_session',
        tournamentId: 't',
        matchId: 'm',
        matchName: 'm',
        teamOneId: TEAM_ONE,
        teamTwoId: TEAM_TWO,
        tournamentRevision: 1,
        rulesetId: 0,
        matchType: 'team_versus',
        transport: 'irc',
        bestOf: 3,
        now: at(0),
      },
      protectFlow,
    );

    // Both teams protect once, alternating.
    state = applyAction(state, {
      kind: 'protect',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 1,
      byUserId: 1,
      at: at(1),
    });
    expect(protectedSlotLabels(state).has('NM1')).toBe(true);
    expect(usedSlotLabels(state).has('NM1')).toBe(false);

    state = applyAction(state, {
      kind: 'protect',
      teamId: TEAM_TWO,
      slotLabel: 'NM2',
      beatmapId: 2,
      byUserId: 2,
      at: at(2),
    });
    expect(protectedSlotLabels(state).size).toBe(2);

    expect(() =>
      applyAction(state, {
        kind: 'ban',
        teamId: TEAM_ONE,
        slotLabel: 'NM1',
        beatmapId: 1,
        byUserId: 1,
        at: at(3),
      }),
    ).toThrow(/protected/);

    state = applyAction(state, {
      kind: 'ban',
      teamId: TEAM_ONE,
      slotLabel: 'NM3',
      beatmapId: 3,
      byUserId: 1,
      at: at(4),
    });
    expect(state.actions.at(-1)?.kind).toBe('ban');
    expect(usedSlotLabels(state).has('NM3')).toBe(true);
  });

  it('grants score-triggered actions and records trigger counts', () => {
    const triggerFlow: MatchFlow = {
      phases: [
        {
          action: 'pick',
          countPerTeam: 2,
          order: 'abab',
        },
      ],
      triggers: [
        {
          subject: 'red',
          threshold: 1,
          action: 'ban',
          count: 2,
          repeatEvery: 0,
          grantTo: 'opponent',
        },
        {
          subject: 'red',
          threshold: 2,
          action: 'protect',
          count: 1,
          repeatEvery: 1,
          grantTo: 'subject',
        },
      ],
    };
    let state = createSession(
      {
        id: 'trigger_session',
        tournamentId: 't',
        matchId: 'm',
        matchName: 'm',
        teamOneId: TEAM_ONE,
        teamTwoId: TEAM_TWO,
        tournamentRevision: 1,
        rulesetId: 0,
        matchType: 'team_versus',
        transport: 'irc',
        bestOf: 5,
        now: at(0),
      },
      triggerFlow,
    );

    state = applyAction(state, {
      kind: 'pick',
      teamId: TEAM_ONE,
      slotLabel: 'NM1',
      beatmapId: 11,
      byUserId: 1,
      at: at(1),
    });
    state = recordResult(state, result('team_one', 'NM1', 2));

    expect(state.triggerCounts['0']).toBe(1);
    expect(state.queue[state.cursor]).toMatchObject({ kind: 'ban', side: 'team_two' });
    expect(state.queue.filter((action) => action.stepId === 'trigger:0')).toHaveLength(2);
  });

  it('renders templates without executing code', () => {
    expect(
      renderTemplate('{{team_red}} {{score_red}}', { team_red: 'Red', score_red: 2 }),
    ).toBe('Red 2');
    expect(renderTemplate('{{constructor}}', {})).toBe('{{constructor}}');
  });
});
describe('closing a room', () => {
  it('marks the session closed and keeps the room association', () => {
    const opened = { ...session(), roomId: '1001', roomName: 'Final' };
    const closed = closeRoomSession(opened, at(9));
    expect(closed.status).toBe('closed');
    expect(closed.roomId).toBe('1001');
    expect(closed.roomName).toBe('Final');
    expect(closed.phase).toBe('aborted');
  });

  it('reopens a closed session when its room is joined again', () => {
    const closed = closeRoomSession({ ...session(), roomId: '1001', roomName: 'Final' }, at(9));
    const opened = reopenRoomSession(closed, at(10));
    expect(opened.status).toBe('active');
    expect(opened.phase).toBe('ban');
    expect(opened.roomId).toBe('1001');
  });
});

describe('manual score and first teams', () => {
  it('adjusts wins within bounds', () => {
    let state = session();
    state = adjustWins(state, 'team_one', -1, at(1));
    expect(state.wins.team_one).toBe(0);
    state = adjustWins(state, 'team_one', 2, at(2));
    expect(state.wins.team_one).toBe(2);
  });

  it('alternates each step from the selected first team', () => {
    const state = setFirstTeams(session(), [
      { stepId: 'phase:0', teamId: TEAM_TWO },
      { stepId: 'phase:1', teamId: TEAM_ONE },
    ]);
    expect(state.firstTeamsSet).toBe(true);
    expect(state.queue[0]?.side).toBe('team_two');
    expect(state.queue[1]?.side).toBe('team_one');
    expect(state.queue[2]?.side).toBe('team_one');
    expect(state.queue[3]?.side).toBe('team_two');
  });

  it('does not crash when resolveOutcome fires triggers with empty results', () => {
    const triggerFlow: MatchFlow = {
      phases: [{ action: 'pick', countPerTeam: 2, order: 'abab' }],
      triggers: [
        { subject: 'red', threshold: 1, repeatEvery: 0, grantTo: 'opponent', action: 'ban', count: 1 },
      ],
    };
    const base = createSession(
      {
        id: 'empty_res_trigger',
        tournamentId: 't',
        matchId: 'm',
        matchName: 'm',
        teamOneId: TEAM_ONE,
        teamTwoId: TEAM_TWO,
        tournamentRevision: 1,
        rulesetId: 0,
        matchType: 'team_versus',
        transport: 'irc',
        bestOf: 5,
        now: at(0),
      },
      triggerFlow,
    );
    const updated = resolveOutcome({ ...base, wins: { team_one: 1, team_two: 0 } }, true);
    expect(updated.queue[0]?.stepId).toBe('trigger:0');
    expect(updated.queue[0]?.grantedByResultId).toBeUndefined();
  });

  it('keeps lobby phase and ignores wins/needsReview on undoLast and amendResult', () => {
    const base = createSession(
      {
        id: 'lobby_ops',
        tournamentId: 't',
        matchId: 'm_lobby',
        matchName: 'Lobby',
        matchKind: 'lobby',
        participantIds: [TEAM_ONE],
        teamOneId: TEAM_ONE,
        teamTwoId: '0',
        tournamentRevision: 1,
        rulesetId: 0,
        matchType: 'head_to_head',
        transport: 'irc',
        bestOf: 1,
        now: at(0),
      },
      null,
    );
    const withAction = {
      ...base,
      actions: [
        {
          id: 'a1',
          kind: 'pick' as const,
          direct: true,
          teamId: null,
          slotLabel: 'NM',
          beatmapId: 100,
          byUserId: null,
          at: at(1),
        },
      ],
      results: [
        {
          id: 'r1',
          slotLabel: 'NM',
          beatmapId: 100,
          scores: [],
          winner: null,
          teamMapScores: { team_one: null, team_two: null },
          source: 'irc' as const,
          recordedAt: at(2),
          winByRuleId: null,
          needsReview: false,
        },
      ],
    };
    const undone = undoLast(withAction, at(3));
    expect(undone.phase).toBe('lobby');

    const amended = amendResult(
      withAction,
      'r1',
      {
        ...withAction.results[0]!,
        winner: 'team_one',
        needsReview: true,
      },
      at(3),
    );
    expect(amended.wins).toEqual({ team_one: 0, team_two: 0 });
    expect(amended.needsReview).toEqual([]);
  });
});
