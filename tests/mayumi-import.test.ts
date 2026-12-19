import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MATCH_ID_PATTERN,
  computeSlotLabels,
  convertMayumiToTournament,
  deriveBestOf,
  mergeMayumiSnapshot,
  parseTournament,
  type MayumiSnapshot,
  type Tournament,
} from '@osmaref/contracts';

function base(overrides: Partial<MayumiSnapshot> = {}): MayumiSnapshot {
  return {
    info: {
      name: 'Test Cup',
      abbreviation: 'TESTCUP',
      mode: 'mania',
      is_group: true,
      status: 'approved',
    },
    players: {
      groups: [
        { name: 'Alpha', members: [11, 12], captains: [10] },
        { name: 'Beta', members: [21], captains: [20] },
      ],
      players: [
        { uid: 10, name: 'Captain A', player: true },
        { uid: 11, name: 'Member A', player: true },
        { uid: 12, name: 'Member A2', player: true },
        { uid: 20, name: 'Captain B', player: true },
        { uid: 21, name: 'Member B', player: true },
        { uid: 99, name: 'Referee', player: false },
      ],
    },
    schedule: [
      {
        stage_name: 'Quarterfinal',
        is_lobby: false,
        match_info: [
          {
            match_id: 'q1',
            datetime: '2026-11-01T13:00:00Z',
            team1: { uid: [10], name: 'Alpha' },
            team2: { uid: [20], name: 'Beta' },
            team1_score: 5,
            team2_score: 2,
            is_winner_bracket: true,
          },
        ],
        lobby_info: [],
      },
    ],
    mapPools: [
      {
        stage_name: 'Quarterfinal',
        mod_bracket: [
          {
            mod: 'NM',
            maps: [
              { map_id: 101, map_name: 'Song One', mapper: 'Mapper', diff_name: 'Insane' },
              { map_id: 102, map_name: 'Song Two', mapper: 'Mapper' },
            ],
          },
          { mod: 'TB', maps: [{ map_id: 103, map_name: 'Tiebreaker' }] },
          { mod: 'FM', maps: [{ map_id: 104, map_name: 'Free' }] },
        ],
      },
    ],
    roundInfo: [
      { stage_name: 'Quarterfinal', is_lobby: false, is_solo_qualifier: false },
    ],
    draw: {
      format: 'single',
      entrants: [
        { id: 'team:Alpha', name: 'Alpha' },
        { id: 'team:Beta', name: 'Beta' },
      ],
      rounds: [
        { id: 'R1', name: 'Quarterfinal', bracket: 'winner', best_of: 7, stage_name: 'Quarterfinal' },
      ],
      matches: [],
    },
    ...overrides,
  };
}

function parse(tournament: ReturnType<typeof convertMayumiToTournament>['tournament']): void {
  const parsed = parseTournament(tournament);
  if (!parsed.success) {
    throw new Error(JSON.stringify(parsed.error.issues, null, 2));
  }
}

describe('Mayumi import', () => {
  it('converts a team tournament', () => {
    const { tournament, notes } = convertMayumiToTournament(base(), { platform: 'stable' });
    parse(tournament);

    expect(tournament.teams.map((team) => team.name)).toEqual(['Alpha', 'Beta']);
    expect(tournament.teams[0]!.members.map((member) => member.userId)).toEqual([10, 11, 12]);
    expect(tournament.teams[0]!.captainUserId).toBe(10);
    expect(tournament.teams[0]!.seed).toBe(1);
    expect(tournament.teams[1]!.seed).toBe(2);
    expect(tournament.teamSize).toBe(3);
    expect(tournament.mode).toBe('mania');
    expect(tournament.sync).toEqual({
      status: 'tracing',
      remote: { provider: 'mayumi', id: 'TESTCUP' },
    });

    expect(tournament.stages).toHaveLength(1);
    const stage = tournament.stages[0]!;
    expect(stage.name).toBe('Quarterfinal');
    expect(stage.type).toBe('knockout');
    expect(deriveBestOf(stage.flow)).toBe(7);
    expect(computeSlotLabels(stage.slots)).toEqual(['NM1', 'NM2', 'TB', 'FM']);
    expect(stage.slots[0]!.beatmap?.title).toBe('Song One');
    expect(stage.matches).toHaveLength(1);
    const match = stage.matches[0]!;
    expect(match.type).toBe('match');
    expect(match.id).toMatch(MATCH_ID_PATTERN);
    if (match.type === 'match') {
      expect(match.teamRedId).toBe(0);
      expect(match.teamBlueId).toBe(1);
      expect(match.result).toEqual({ scoreRed: 5, scoreBlue: 2, roomIds: [], activeRoomId: null, beatmaps: [] });
      expect(match.scheduledAt).toBe('2026-11-01T13:00:00.000Z');
      expect(match.external).toEqual({
        provider: 'mayumi',
        stageName: 'Quarterfinal',
        matchId: 'q1',
        lobbyName: null,
        matchUrls: [],
      });
    }
    expect(notes).toEqual([]);
  });

  it('reads best-of from the public draw', () => {
    const { tournament } = convertMayumiToTournament(base(), { platform: 'stable' });
    parse(tournament);
    expect(deriveBestOf(tournament.stages[0]!.flow)).toBe(7);
  });

  it('maps FM by platform', () => {
    const stable = convertMayumiToTournament(base(), { platform: 'stable' }).tournament;
    const stableFm = stable.stages[0]!.slots.find((slot) => slot.category === 'FM');
    expect(stableFm?.freemod).toBe(true);
    expect(stableFm?.freestyle).toBeUndefined();
    expect(stableFm?.allowedMods).toBeUndefined();

    const lazer = convertMayumiToTournament(base(), { platform: 'lazer' }).tournament;
    const lazerFm = lazer.stages[0]!.slots.find((slot) => slot.category === 'FM');
    expect(lazerFm?.freemod).toBeUndefined();
    expect(lazerFm?.freestyle).toBe(true);
    expect(lazer.stages[0]!.winCondition).toBeUndefined();
  });

  it('normalises pool codes and rulesets', () => {
    const { tournament } = convertMayumiToTournament(
      base({
        mapPools: [
          {
            stage_name: 'Quarterfinal',
            mod_bracket: [
              { mod: 'O!M4K', maps: [{ map_id: 201 }] },
              { mod: 'HD', maps: [{ map_id: 202 }] },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    const slots = tournament.stages[0]!.slots;
    expect(slots.map((slot) => slot.category)).toEqual(['OM4K', 'HD']);
    expect(slots[0]!.rulesetId).toBe(3);
    expect(slots[0]!.requiredMods).toEqual([]);
    expect(slots[1]!.requiredMods).toEqual(['HD']);
    expect(computeSlotLabels(slots)).toEqual(['OM4K', 'HD']);

    const taiko = convertMayumiToTournament(
      base({
        mapPools: [
          {
            stage_name: 'Quarterfinal',
            mod_bracket: [
              { mod: 'TAIKO', maps: [{ map_id: 301 }] },
              { mod: 'STD', maps: [{ map_id: 302 }] },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    expect(taiko.tournament.stages[0]!.slots.map((slot) => slot.category)).toEqual([
      'TAIKO',
      'STD',
    ]);
    expect(taiko.tournament.stages[0]!.slots[0]!.rulesetId).toBe(1);
  });

  it('adjusts an even best-of', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({
        draw: {
          entrants: [],
          rounds: [{ id: 'R1', stage_name: 'Quarterfinal', best_of: 6 }],
          matches: [],
        },
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    expect(deriveBestOf(tournament.stages[0]!.flow)).toBe(7);
    expect(notes.some((note) => note.includes('adjusted to 7'))).toBe(true);
  });

  it('falls back to 9 when no best-of is published', () => {
    const { tournament } = convertMayumiToTournament(
      base({ draw: { entrants: [], rounds: [], matches: [] } }),
      { platform: 'stable' },
    );
    expect(deriveBestOf(tournament.stages[0]!.flow)).toBe(9);
  });

  it('stores a forfeit as 0:0 with forfeit direction and notes it', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
                team1_score: -1,
                team2_score: 0,
              },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    const match = tournament.stages[0]!.matches[0]!;
    expect(match.result).toEqual({
      scoreRed: 0,
      scoreBlue: 0,
      forfeit: 'red',
      roomIds: [],
      activeRoomId: null,
      beatmaps: [],
    });
    expect(notes.some((note) => note.includes('forfeit'))).toBe(true);
  });

  it('skips matches without decided teams', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: null,
                team2: null,
              },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    expect(tournament.stages[0]!.matches).toHaveLength(0);
    expect(notes.some((note) => note.includes('no decided teams'))).toBe(true);
  });

  it('matches teams by captain uid before falling back to the name', () => {
    const { tournament } = convertMayumiToTournament(
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha (old name)' },
                team2: { uid: [20], name: 'Beta (old name)' },
              },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    expect(tournament.stages[0]!.matches).toHaveLength(1);
  });

  it('keeps working when the schedule and pool are empty', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({ schedule: null, mapPools: null, roundInfo: null, draw: null }),
      { platform: 'lazer' },
    );
    parse(tournament);
    expect(tournament.stages).toEqual([]);
    expect(notes.length).toBeGreaterThan(0);
  });

  it('maps mode all to multi', () => {
    const { tournament } = convertMayumiToTournament(
      base({ info: { name: 'Multi', abbreviation: 'MULTI', mode: 'all', is_group: true } }),
      { platform: 'stable' },
    );
    expect(tournament.mode).toBe('multi');
  });

  it('drops the solo qualifier when team rosters exist', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({
        schedule: [
          {
            stage_name: 'Qualifier',
            is_lobby: true,
            lobby_info: [
              {
                lobby_name: 'Lobby A',
                match_id: 'l1',
                datetime: '2026-10-01T12:00:00Z',
                participants: [{ uid: [99], name: 'Referee' }],
              },
            ],
          },
          {
            stage_name: 'Quarterfinal',
            is_lobby: false,
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
              },
            ],
          },
        ],
        roundInfo: [
          { stage_name: 'Qualifier', is_lobby: true, is_solo_qualifier: true },
          { stage_name: 'Quarterfinal', is_lobby: false },
        ],
      }),
      { platform: 'stable' },
    );
    parse(tournament);
    expect(tournament.stages.map((stage) => stage.name)).toEqual(['Quarterfinal']);
    expect(notes.some((note) => note.includes('Dropped qualifier'))).toBe(true);
  });

  it('builds one-person teams from lobby participants when nobody is grouped', () => {
    const { tournament } = convertMayumiToTournament(
      {
        info: { name: 'Solo Cup', abbreviation: 'SOLO', mode: 'mania', is_group: false },
        players: {
          groups: null,
          players: [
            { uid: 501, name: 'Solo A', player: true },
            { uid: 502, name: 'Solo B', player: true },
            { uid: 503, name: 'Staff', player: false },
          ],
        },
        schedule: [
          {
            stage_name: 'Qualifier',
            is_lobby: true,
            lobby_info: [
              {
                lobby_name: 'Lobby A',
                match_id: 'l1',
                datetime: '2026-10-01T12:00:00Z',
                match_url: ['https://osu.ppy.sh/community/matches/120000123'],
                participants: [{ uid: [501], name: 'Solo A' }, { uid: [502], name: 'Solo B' }],
                referee: [
                  { uid: [901], name: 'Ref A' },
                  { uid: [902, 903], name: 'Ref B' },
                ],
              },
            ],
            match_info: [],
          },
        ],
        mapPools: null,
        roundInfo: [{ stage_name: 'Qualifier', is_lobby: true, is_solo_qualifier: true }],
        draw: null,
      },
      { platform: 'stable' },
    );
    parse(tournament);
    expect(tournament.teamSize).toBe(1);
    expect(tournament.teams.map((team) => team.name)).toEqual(['Solo A', 'Solo B']);
    expect(tournament.stages[0]!.flow).toBeNull();
    const match = tournament.stages[0]!.matches[0]!;
    expect(match.type).toBe('lobby');
    if (match.type === 'lobby') {
      expect(match.roomMode).toBe('head_to_head');
      expect(match.teamIds).toEqual([0, 1]);
      expect(match.result).toEqual({
        roomIds: [120000123],
        activeRoomId: 120000123,
        beatmaps: [],
      });
      expect(match.external).toEqual({
        provider: 'mayumi',
        stageName: 'Qualifier',
        matchId: 'l1',
        lobbyName: 'Lobby A',
        matchUrls: ['https://osu.ppy.sh/community/matches/120000123'],
      });
      expect(match.refereeIds).toEqual([901, 902, 903]);
    }
  });

  it('creates a stage without a pool when the pool stage is missing', () => {
    const { tournament, notes } = convertMayumiToTournament(
      base({ mapPools: [] }),
      { platform: 'stable' },
    );
    parse(tournament);
    expect(tournament.stages[0]!.slots).toEqual([]);
    expect(notes.some((note) => note.includes('no published mappool'))).toBe(false);
  });

  it('notes a missing draw', () => {
    const { tournament, notes } = convertMayumiToTournament(base({ draw: null }), {
      platform: 'stable',
    });
    parse(tournament);
    expect(notes.some((note) => note.includes('draw is not published'))).toBe(true);
  });
});

describe('Mayumi import: NOC26FALL snapshot', () => {
  const snapshot = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tests/fixtures/mayumi-nocfall.json'), 'utf8'),
  ) as MayumiSnapshot;

  const { tournament, notes } = convertMayumiToTournament(snapshot, { platform: 'stable' });

  it('converts the real tournament', () => {
    parse(tournament);
    expect(tournament.teams).toHaveLength(4);
    for (const team of tournament.teams) {
      expect(team.members).toHaveLength(4);
      expect(team.members[0]!.userId).toBe(team.captainUserId);
    }
    expect(tournament.teamSize).toBe(4);
    expect(tournament.mode).toBe('mania');
  });

  it('drops the solo qualifier and keeps the knockout stages', () => {
    expect(tournament.stages.map((stage) => stage.name)).toEqual(['半决赛', '决赛', '总决赛']);
    expect(tournament.stages.map((stage) => deriveBestOf(stage.flow))).toEqual([9, 11, 13]);
    expect(tournament.stages.map((stage) => stage.slots.length)).toEqual([13, 15, 17]);
    expect(notes.some((note) => note.includes('Dropped qualifier'))).toBe(true);
  });

  it('keeps every scheduled match with its score and time', () => {
    const matches = tournament.stages.flatMap((stage) => stage.matches);
    expect(matches).toHaveLength(6);
    const first = matches[0]!;
    expect(first.scheduledAt).toBe('2026-10-17T13:00:00.000Z');
    expect(first.result).toEqual({
      scoreRed: 2,
      scoreBlue: 5,
      roomIds: [122026887],
      activeRoomId: 122026887,
      beatmaps: [],
    });
    expect(matches.map((match) => match.result.activeRoomId)).toEqual([
      122026887, 122032633, 122060823, 122067057, 122095599, 122100150,
    ]);
    for (const match of matches) {
      expect(match.type).toBe('match');
    }
  });

  it('keeps pool labels in pool order per category', () => {
    const slots = tournament.stages[0]!.slots;
    const labels = computeSlotLabels(slots);
    expect(labels.every((label) => /^[A-Z0-9]+$/.test(label))).toBe(true);
    const tb = slots.filter((slot) => slot.category === 'TB');
    expect(tb).toHaveLength(1);
    expect(labels[slots.indexOf(tb[0]!)]).toBe('TB');
  });
});

describe('Mayumi tracing merge', () => {
  function imported(overrides: Partial<MayumiSnapshot> = {}): Tournament {
    const { tournament } = convertMayumiToTournament(base(overrides), { platform: 'stable' });
    return {
      ...tournament,
      id: 'abc123',
      sync: {
        status: 'tracing',
        remote: { provider: 'mayumi', id: 'TESTCUP' },
      },
    };
  }

  function parseMerged(tournament: Tournament): Tournament {
    const parsed = parseTournament(tournament);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues, null, 2));
    return parsed.data;
  }

  it('reports no change when Mayumi has nothing new', () => {
    const local = imported();
    const merged = mergeMayumiSnapshot(local, base());
    expect(merged.changed).toBe(false);
    expect(merged.tournament.teams).toEqual(local.teams);
    expect(merged.tournament.stages).toEqual(local.stages);
  });

  it('keeps the ids that sessions and results are attached to', () => {
    const local = imported();
    const merged = mergeMayumiSnapshot(local, base({ mapPools: [] })).tournament;
    parseMerged(merged);
    expect(merged.id).toBe('abc123');
    expect(merged.teams.map((team) => team.id)).toEqual([0, 1]);
    expect(merged.stages[0]!.matches[0]!.id).toBe(local.stages[0]!.matches[0]!.id);
  });

  it('keeps local flow, Win-by, webhooks and automation', () => {
    const local = imported();
    local.stages[0]!.winByRuleId = 'custom:rule';
    local.stages[0]!.flow = {
      phases: [{ action: 'pick', countPerTeam: 5, order: 'abab' }],
      triggers: [
        {
          subject: 'red',
          threshold: 3,
          repeatEvery: 0,
          grantTo: 'opponent',
          action: 'ban',
          count: 1,
        },
      ],
    };
    local.automation.match_finished = [{ type: 'chat', template: 'gg' }];
    local.webhooks = [
      { kind: 'discord', name: 'hook', url: 'https://example.com/hook', triggers: ['match_finished'] },
    ];

    const merged = mergeMayumiSnapshot(local, base());
    expect(merged.changed).toBe(false);
    const stage = merged.tournament.stages[0]!;
    expect(deriveBestOf(stage.flow)).toBe(11);
    expect(stage.winByRuleId).toBe('custom:rule');
    expect(stage.flow?.triggers).toHaveLength(1);
    expect(merged.tournament.automation.match_finished).toEqual([
      { type: 'chat', template: 'gg' },
    ]);
    expect(merged.tournament.webhooks).toHaveLength(1);
  });

  it('follows Mayumi when the published pool is withdrawn', () => {
    const local = imported();
    expect(local.stages[0]!.slots.length).toBeGreaterThan(0);
    const merged = mergeMayumiSnapshot(local, base({ mapPools: [] }));
    expect(merged.changed).toBe(true);
    expect(merged.tournament.stages[0]!.slots).toEqual([]);
  });

  it('replaces the pool but keeps local mods and covers for surviving maps', () => {
    const local = imported();
    const first = local.stages[0]!.slots[0]!;
    local.stages[0]!.slots[0] = {
      ...first,
      requiredMods: ['HD'],
      beatmap: first.beatmap ? { ...first.beatmap, coverUrl: 'osmaref-cover://cover/abc123/101.jpg' } : null,
    };
    const merged = mergeMayumiSnapshot(
      local,
      base({
        mapPools: [
          {
            stage_name: 'Quarterfinal',
            mod_bracket: [{ mod: 'NM', maps: [{ map_id: 101 }, { map_id: 105 }] }],
          },
        ],
      }),
    ).tournament;
    parseMerged(merged);
    const slots = merged.stages[0]!.slots;
    expect(slots.map((slot) => slot.beatmapId)).toEqual([101, 105]);
    expect(slots[0]!.requiredMods).toEqual(['HD']);
    expect(slots[0]!.beatmap?.coverUrl).toBe('osmaref-cover://cover/abc123/101.jpg');
  });

  it('merges schedule changes into the existing match', () => {
    const local = imported();
    const resultBefore = local.stages[0]!.matches[0]!.result;
    const merged = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-02T18:30:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
                team1_score: 1,
                team2_score: 4,
                match_url: ['https://osu.ppy.sh/community/matches/555'],
                referee: [{ uid: [77] }],
              },
            ],
          },
        ],
      }),
    );
    expect(merged.changed).toBe(true);
    const match = merged.tournament.stages[0]!.matches[0]!;
    parseMerged(merged.tournament);
    expect(match.id).toBe(local.stages[0]!.matches[0]!.id);
    expect(match.scheduledAt).toBe('2026-11-02T18:30:00.000Z');
    expect(match.refereeIds).toEqual([77]);
    if (match.type !== 'match') throw new Error('expected match');
    expect(match.result.scoreRed).toBe(1);
    expect(match.result.scoreBlue).toBe(4);
    expect(match.result.roomIds).toEqual([555]);
    expect(match.result.beatmaps).toEqual(resultBefore.beatmaps);
  });

  it('keeps a locally recorded score while Mayumi still reports 0:0', () => {
    const local = imported();
    local.stages[0]!.matches[0]!.result = {
      scoreRed: 5,
      scoreBlue: 2,
      roomIds: [111],
      activeRoomId: 111,
      beatmaps: [{ slotLabel: 'NM1', beatmapId: 101, winner: 'red', scores: [] }],
    };
    const merged = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
                team1_score: 3,
                team2_score: 0,
                match_url: ['https://osu.ppy.sh/community/matches/222'],
              },
            ],
          },
        ],
      }),
    );
    const match = merged.tournament.stages[0]!.matches[0]!;
    if (match.type !== 'match') throw new Error('expected match');
    expect(match.result.scoreRed).toBe(3);
    expect(match.result.scoreBlue).toBe(0);
    expect(match.result.roomIds).toEqual([111, 222]);
    expect(match.result.activeRoomId).toBe(111);
    expect(match.result.beatmaps).toHaveLength(1);
  });

  it('adds, renames and removes teams without reusing ids', () => {
    const local = imported();
    const removedId = local.teams.find((team) => team.name === 'Beta')!.id;
    const merged = mergeMayumiSnapshot(
      local,
      base({
        players: {
          groups: [
            { name: 'Alpha Prime', members: [11, 12], captains: [10] },
            { name: 'Gamma', members: [31], captains: [30] },
          ],
          players: [
            { uid: 10, name: 'Captain A', player: true },
            { uid: 11, name: 'Member A', player: true },
            { uid: 12, name: 'Member A2', player: true },
            { uid: 30, name: 'Captain C', player: true },
            { uid: 31, name: 'Member C', player: true },
          ],
        },
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha Prime' },
                team2: { uid: [30], name: 'Gamma' },
              },
            ],
          },
        ],
      }),
    ).tournament;
    parseMerged(merged);
    expect(merged.teams.map((team) => team.name)).toEqual(['Alpha Prime', 'Gamma']);
    expect(merged.teams[0]!.id).toBe(0);
    expect(merged.teams[1]!.id).not.toBe(removedId);
    const match = merged.stages[0]!.matches[0]!;
    expect(match.type).toBe('match');
    if (match.type !== 'match') throw new Error('expected match fixture');
    expect(match.teamRedId).toBe(0);
    expect(match.teamBlueId).toBe(merged.teams[1]!.id);
  });

  it('adds new matches and drops removed ones', () => {
    const local = imported();
    const merged = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q2',
                datetime: '2026-11-03T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
              },
            ],
          },
        ],
      }),
    ).tournament;
    parseMerged(merged);
    const matches = merged.stages[0]!.matches;
    expect(matches.map((match) => match.external?.matchId)).toEqual(['q2']);
    expect(matches[0]!.id).not.toBe(local.stages[0]!.matches[0]!.id);
    expect(matches[0]!.type).toBe('match');
    if (matches[0]!.type !== 'match') throw new Error('expected match fixture');
    expect(matches[0]!.teamRedId).toBe(0);
    expect(matches[0]!.teamBlueId).toBe(1);
  });

  it('adds new stages with the converter defaults', () => {
    const local = imported();
    const merged = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          ...base().schedule!,
          {
            stage_name: 'Final',
            match_info: [
              {
                match_id: 'f1',
                datetime: '2026-12-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
              },
            ],
          },
        ],
      }),
    ).tournament;
    parseMerged(merged);
    expect(merged.stages.map((stage) => stage.name)).toEqual(['Quarterfinal', 'Final']);
    expect(deriveBestOf(merged.stages[1]!.flow)).toBe(9);
    expect(merged.stages[1]!.flow?.phases.some((phase) => phase.action === 'pick')).toBe(true);
  });

  it('builds a flow when a lobby stage also carries match_info', () => {
    const { tournament } = convertMayumiToTournament(
      base({
        players: {
          players: [
            { uid: 10, name: 'Alpha', player: true },
            { uid: 20, name: 'Beta', player: true },
          ],
          groups: [],
        },
        roundInfo: [{ stage_name: 'Round 1', is_lobby: true }],
        schedule: [
          {
            stage_name: 'Round 1',
            match_info: [
              {
                match_id: 'm_hybrid',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
                match_url: ['https://osu.ppy.sh/mp/101', 'https://osu.ppy.sh/mp/202'],
              },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parseMerged(tournament);
    const stage = tournament.stages[0]!;
    expect(stage.flow).not.toBeNull();
    expect(stage.matches[0]!.result.roomIds).toEqual([101, 202]);
    expect(stage.matches[0]!.result.activeRoomId).toBe(202);
  });

  it('preserves local match id and result when Mayumi moves a match across stages', () => {
    const local = imported();
    const originalId = local.stages[0]!.matches[0]!.id;
    const merged = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          {
            stage_name: 'Semifinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-02T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
              },
            ],
          },
        ],
      }),
    ).tournament;
    parseMerged(merged);
    expect(merged.stages[0]!.name).toBe('Semifinal');
    expect(merged.stages[0]!.matches[0]!.id).toBe(originalId);
  });

  it('clears local groupId when Mayumi changes match teams outside the group', () => {
    const local = imported();
    local.teams.push({
      id: 2,
      name: 'Gamma',
      captainUserId: 30,
      members: [{ userId: 30, username: 'G' }],
      seed: null,
    });
    const prevStage = local.stages[0]!;
    local.stages[0] = {
      ...prevStage,
      type: 'group',
      groups: [{ id: 0, name: 'Group A', teamIds: [0, 1] }],
      matches: prevStage.matches.map((m) => ({ ...m, groupId: 0 })),
    };

    const result = mergeMayumiSnapshot(
      local,
      base({
        players: {
          players: [
            { uid: 10, name: 'A' },
            { uid: 20, name: 'B' },
            { uid: 30, name: 'G' },
          ],
          groups: [
            { name: 'Alpha', captains: [10], members: [10] },
            { name: 'Beta', captains: [20], members: [20] },
            { name: 'Gamma', captains: [30], members: [30] },
          ],
        },
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [30], name: 'Gamma' },
              },
            ],
          },
        ],
      }),
    );
    parseMerged(result.tournament);
    expect(result.tournament.stages[0]!.matches[0]!.groupId).toBeNull();
  });

  it('restores a flow when local null-flow stage receives a match fixture', () => {
    const local = imported();
    local.stages[0]!.flow = null;
    local.stages[0]!.matches = [];
    const merged = mergeMayumiSnapshot(local, base()).tournament;
    parseMerged(merged);
    expect(merged.stages[0]!.flow).not.toBeNull();
  });

  it('keeps local scheduledAt when remote match omits a readable date', () => {
    const local = imported();
    const originalDate = local.stages[0]!.matches[0]!.scheduledAt;
    const result = mergeMayumiSnapshot(
      local,
      base({
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'q1',
                datetime: null,
                team1: { uid: [10], name: 'Alpha' },
                team2: { uid: [20], name: 'Beta' },
              },
            ],
          },
        ],
      }),
      { now: new Date('2026-12-20T00:00:00.000Z') },
    );
    expect(result.tournament.stages[0]!.matches[0]!.scheduledAt).toBe(originalDate);
    expect(result.changed).toBe(false);
  });

  it('handles 0:0 forfeit (blue) and solo player:<uid> entrant seeds', () => {
    const { tournament } = convertMayumiToTournament(
      base({
        players: {
          players: [
            { uid: 10, name: 'A', player: true },
            { uid: 20, name: 'B', player: true },
          ],
          groups: [],
        },
        draw: { entrants: [{ id: 'player:20' }, { id: 'player:10' }], rounds: [] },
        schedule: [
          {
            stage_name: 'Quarterfinal',
            match_info: [
              {
                match_id: 'ff_blue',
                datetime: '2026-11-01T13:00:00Z',
                team1: { uid: [10], name: 'A' },
                team2: { uid: [20], name: 'B' },
                team1_score: 0,
                team2_score: -1,
              },
            ],
          },
        ],
      }),
      { platform: 'stable' },
    );
    parseMerged(tournament);
    expect(tournament.teams.find((t) => t.name === 'B')?.seed).toBe(1);
    expect(tournament.teams.find((t) => t.name === 'A')?.seed).toBe(2);
    const match = tournament.stages[0]!.matches[0]!;
    expect(match.type).toBe('match');
    if (match.type !== 'match') throw new Error('expected match fixture');
    expect(match.result.forfeit).toBe('blue');
  });
});
