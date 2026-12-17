import { describe, expect, it } from 'vitest';
import { createEmptyTournament, type Match } from '@osmaref/contracts';
import {
  collectRefereeMatches,
  collectStageMatches,
} from '../apps/desktop/src/renderer/src/match-pick';

function makeMatch(
  id: string,
  scheduledAt: string,
  refereeIds: number[],
): Match {
  return {
    id,
    type: 'match',
    groupId: null,
    teamRedId: 0,
    teamBlueId: 1,
    refereeIds,
    scheduledAt,
    result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
    roomMode: 'team_versus',
  };
}

function makeLobby(
  id: string,
  scheduledAt: string,
  refereeIds: number[],
): Match {
  return {
    id,
    type: 'lobby',
    groupId: null,
    teamIds: [0, 1],
    refereeIds,
    scheduledAt,
    result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
    roomMode: 'head_to_head',
  };
}

describe('collectRefereeMatches', () => {
  it('returns empty when no user is signed in', () => {
    const tournament = createEmptyTournament('Cup A');
    tournament.stages[0]!.matches = [
      makeMatch('m1', '2026-12-20T12:00:00.000Z', [42]),
    ];
    expect(collectRefereeMatches([tournament], null)).toEqual([]);
  });

  it('collects matches across tournaments and stages sorted by time while preserving stage index', () => {
    const cupA = createEmptyTournament('Cup A');
    cupA.abbreviation = 'CA';
    const stageA1 = cupA.stages[0]!;
    stageA1.name = 'Qualifiers';
    stageA1.matches = [
      makeMatch('a-other', '2026-12-20T10:00:00.000Z', [99]),
      makeLobby('a-mine', '2026-12-20T14:00:00.000Z', [100, 42]),
    ];

    const cupB = createEmptyTournament('Cup B');
    cupB.abbreviation = 'CB';
    const stageB1 = cupB.stages[0]!;
    stageB1.name = 'Finals';
    stageB1.matches = [
      makeMatch('b-later', '2026-12-21T08:00:00.000Z', [42]),
      makeMatch('b-unassigned', '2026-12-20T09:00:00.000Z', []),
      makeMatch('b-earliest', '2026-12-20T11:00:00.000Z', [42]),
    ];

    const result = collectRefereeMatches([cupA, cupB], 42);
    expect(
      result.map((entry) => ({
        tournament: entry.tournament.abbreviation,
        stage: entry.stage.name,
        matchId: entry.match.id,
        index: entry.index,
      })),
    ).toEqual([
      { tournament: 'CB', stage: 'Finals', matchId: 'b-earliest', index: 2 },
      { tournament: 'CA', stage: 'Qualifiers', matchId: 'a-mine', index: 1 },
      { tournament: 'CB', stage: 'Finals', matchId: 'b-later', index: 0 },
    ]);
  });
});

describe('collectStageMatches', () => {
  it('sorts stage matches by scheduledAt without mutating the source array', () => {
    const cup = createEmptyTournament('Cup A');
    const stage = cup.stages[0]!;
    stage.matches = [
      makeMatch('m-late', '2026-12-20T18:00:00.000Z', []),
      makeMatch('m-early', '2026-12-20T12:00:00.000Z', []),
    ];

    const result = collectStageMatches(cup, stage);
    expect(result.map((entry) => [entry.match.id, entry.index])).toEqual([
      ['m-early', 1],
      ['m-late', 0],
    ]);
    expect(stage.matches.map((match) => match.id)).toEqual(['m-late', 'm-early']);
  });
});
