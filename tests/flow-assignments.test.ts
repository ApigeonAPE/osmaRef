import { describe, expect, it } from 'vitest';
import { BeatmapResultSchema, type MatchFlow, type MatchSession, type TeamSide } from '@osmaref/contracts';
import {
  applyAction,
  createSession,
  phaseFirstSide,
  recordResult,
  setFirstTeams,
  undoLast,
} from '@osmaref/domain';

const at = '2026-01-01T00:00:00.000Z';

function session(phaseOrder: 'abab' | 'aabb' | 'abba', repeatEvery = 0) {
  const flow: MatchFlow = {
    id: 'flow',
    name: 'Picks',
    phases: [{ id: 'p', action: 'pick', countPerTeam: 2, phaseOrder }],
    triggers: [{
      id: 'b', subject: 'team_one', threshold: 1, action: 'ban',
      count: 2, repeatEvery, grantTo: 'opponent',
    }],
  };
  return createSession({
    id: 's', tournamentId: 't', matchId: 'm', matchName: 'Red vs Blue',
    tournamentRevision: 1, teamOneId: 'red', teamTwoId: 'blue',
    rulesetId: 0, matchType: 'team_versus', transport: 'irc', bestOf: 5, now: at,
  }, flow);
}

function act(state: MatchSession, slotLabel: string) {
  const next = state.queue[state.cursor]!;
  return applyAction(state, {
    kind: next.kind, teamId: next.side === 'team_one' ? 'red' : 'blue',
    slotLabel, beatmapId: 100, byUserId: null, at,
  });
}

function score(state: MatchSession, slotLabel: string, winner: TeamSide) {
  return recordResult(act(state, slotLabel), BeatmapResultSchema.parse({
    id: slotLabel, slotLabel, beatmapId: 100, winner, recordedAt: at,
  }));
}

function choose(state: MatchSession, teamId: string) {
  return setFirstTeams(state, [{ stepId: 'p', teamId }]);
}

function order(state: MatchSession) {
  return state.queue.map((item) => item.side === 'team_one' ? 'a' : 'b').join('');
}

describe('first teams', () => {
  it.each([
    ['abab', 'baba'],
    ['aabb', 'bbaa'],
    ['abba', 'baab'],
  ] as const)('keeps %s across repeated changes', (pattern, reversed) => {
    const initial = choose(session(pattern), 'red');
    expect(order(initial)).toBe(pattern);
    const changed = choose(initial, 'blue');
    expect(order(changed)).toBe(reversed);
    expect(choose(changed, 'blue').queue).toEqual(changed.queue);
    expect(choose(changed, 'red').queue).toEqual(initial.queue);
  });

  it('preserves history and bonus sides when reassigning an in-progress phase', () => {
    const before = score(session('abba'), 'NM1', 'team_one');
    const changed = choose(before, 'blue');
    expect(changed.firstTeamsSet).toBe(true);
    expect(changed.queue.slice(0, 3)).toEqual(before.queue.slice(0, 3));
    expect(order(changed)).toBe('abbaab');
    expect(phaseFirstSide(changed.queue[1]!, changed)).toBeNull();
    expect(phaseFirstSide(changed.queue[3]!, changed)).toBe('team_two');
    expect(choose(changed, 'blue').queue).toEqual(changed.queue);
    expect(choose(changed, 'red').queue).toEqual(before.queue);
  });
});

describe('undo score triggers', () => {
  it('revokes both bans and grants them once when the threshold is reached again', () => {
    const initial = session('abab');
    const scored = score(initial, 'NM1', 'team_one');
    expect(scored.queue[1]?.grantedByResultId).toBe('NM1');
    const undone = undoLast(scored, at);
    expect(undone.queue).toEqual(initial.queue);
    expect(undone.triggerCounts).toEqual({});
    const otherWinner = score(undone, 'NM1', 'team_two');
    expect(otherWinner.queue).toEqual(initial.queue);
    const replay = score(otherWinner, 'NM2', 'team_one');
    expect(replay.queue.filter((item) => item.grantedByResultId === 'NM2')).toHaveLength(2);
    expect(replay.triggerCounts).toEqual({ b: 1 });
  });

  it('keeps grants when undoing a ban and removes only the latest repeat on score undo', () => {
    const first = score(session('abab', 1), 'NM1', 'team_one');
    const banned = act(first, 'NM2');
    expect(undoLast(banned, at).queue).toEqual(first.queue);
    const ready = act(banned, 'NM3');
    const second = score(ready, 'NM4', 'team_one');
    expect(second.triggerCounts).toEqual({ b: 2 });
    const undone = undoLast(second, at);
    expect(undone.queue).toEqual(ready.queue);
    expect(undone.triggerCounts).toEqual({ b: 1 });
    expect(score(undone, 'NM4', 'team_one').queue).toEqual(second.queue);
  });

  it('revokes pending grants saved before source tracking', () => {
    const initial = session('abab');
    const scored = score(initial, 'NM1', 'team_one');
    for (const action of scored.queue) delete action.grantedByResultId;
    expect(undoLast(scored, at).queue).toEqual(initial.queue);
  });
});

it('undoes an unscored direct replay without removing the earlier result', () => {
  const initial = session('abab');
  initial.queue = initial.queue.slice(0, 1);
  const scored = score(initial, 'NM1', 'team_two');
  expect(scored.phase).toBe('review');
  const undone = undoLast({
    ...scored,
    actions: [...scored.actions, { ...scored.actions[0]!, id: 'replay', direct: true }],
    currentSlotLabel: 'NM1',
    currentBeatmapId: 100,
    phase: 'playing',
  }, at);
  expect(undone.results).toEqual(scored.results);
  expect(undone.cursor).toBe(scored.cursor);
  expect(undone.phase).toBe('review');
  expect(undoLast(undone, at).needsReview).toEqual([]);
});
