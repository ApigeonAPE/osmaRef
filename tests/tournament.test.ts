import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_WIN_BY_RULE_ID,
  MATCH_ID_PATTERN,
  TOURNAMENT_DOCUMENT_TITLE,
  TOURNAMENT_SCHEMA_VERSION,
  TournamentDocumentSchema,
  TournamentSchema,
  buildRoomName,
  composeSlotLabel,
  createEmptyTournament,
  createMatchId,
  deriveBestOf,
  findSlotByLabel,
  fromTournamentDocument,
  normalizeSlotLabel,
  parseTournament,
  parseTournamentDocument,
  slotLabelSequence,
  toTournamentDocument,
  validateTournamentReferences,
  type MappoolSlot,
} from '@osmaref/contracts';

function stableSlot(overrides: Partial<MappoolSlot> & Pick<MappoolSlot, 'beatmapId'>): MappoolSlot {
  return {
    category: 'NM',
    beatmap: null,
    rulesetId: null,
    requiredMods: [],
    freemod: false,
    ...overrides,
  };
}

function twoTeamMatch(id = 'k7m2p9x4') {
  return {
    id,
    type: 'match' as const,
    groupId: null,
    teamRedId: 0,
    teamBlueId: 1,
    refereeIds: [],
    scheduledAt: '2026-01-01T00:00:00.000Z',
    result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
    roomMode: 'team_versus' as const,
  };
}

function lobbyMatch(id = 'q4n8v2c5', teamIds = [0, 1]) {
  return {
    id,
    type: 'lobby' as const,
    groupId: null,
    teamIds,
    refereeIds: [],
    scheduledAt: '2026-01-01T00:00:00.000Z',
    result: { roomIds: [], activeRoomId: null, beatmaps: [] },
    roomMode: 'head_to_head' as const,
  };
}

describe('match ids', () => {
  it('generates 8-character opaque match ids excluding l', () => {
    const used = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const id = createMatchId(used);
      expect(id).toMatch(MATCH_ID_PATTERN);
      expect(id).not.toContain('l');
      used.add(id);
    }
    expect(used.size).toBe(200);
  });
});

describe('room names', () => {
  it('uses the abbreviation and bracketed team names', () => {
    const tournament = createEmptyTournament('Test Cup');
    tournament.abbreviation = 'TC';
    tournament.teams = [
      { id: 0, name: 'Alpha', captainUserId: null, seed: null, members: [] },
      { id: 1, name: 'Beta', captainUserId: null, seed: null, members: [] },
    ];
    const stage = tournament.stages[0]!;
    expect(buildRoomName(tournament, stage, twoTeamMatch())).toBe('TC: (Alpha) vs (Beta)');
  });

  it('numbers lobby rooms within the stage', () => {
    const tournament = createEmptyTournament('Test Cup');
    tournament.abbreviation = 'TC';
    const stage = tournament.stages[0]!;
    stage.matches = [lobbyMatch('a1b2c3d4'), twoTeamMatch('b2c3d4e5'), lobbyMatch('c3d4e5f6')];
    expect(buildRoomName(tournament, stage, stage.matches[2]!)).toBe('TC: (Lobby) vs (#3)');
  });
});

describe('tournament schema v10', () => {
  it('accepts a freshly created tournament', () => {
    const tournament = createEmptyTournament('Test Cup');
    const parsed = TournamentSchema.safeParse(tournament);
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues, null, 2));
    expect(parsed.data.version).toBe(TOURNAMENT_SCHEMA_VERSION);
    expect(parsed.data.sync).toEqual({ status: 'local' });
    expect(parsed.data.platform).toBe('stable');
    expect(parsed.data.stages[0]?.flow?.phases.map((p) => p.action)).toEqual(['ban', 'pick']);
    expect(parsed.data.stages[0]?.flow?.phases[1]?.countPerTeam).toBe(4);
    expect(deriveBestOf(parsed.data.stages[0]!.flow)).toBe(9);
  });

  it('round-trips through portable TournamentDocument and strips local fields', () => {
    const tournament = createEmptyTournament('Portable Cup');
    tournament.stages[0]!.slots = [
      stableSlot({
        beatmapId: 12345,
        category: 'NM',
        beatmap: {
          title: 'Track',
          artist: 'Artist',
          mapper: 'Mapper',
          difficultyName: 'Insane',
          beatmapsetId: 99,
          coverUrl: 'osmaref-cover://cover/abc/12345.jpg',
        },
      }),
    ];
    const doc = toTournamentDocument(tournament, []);
    expect(doc.title).toBe(TOURNAMENT_DOCUMENT_TITLE);
    expect(doc.version).toBe(10);
    expect(doc).not.toHaveProperty('id');
    expect(doc).not.toHaveProperty('revision');
    expect(doc).not.toHaveProperty('createdAt');
    expect(doc).not.toHaveProperty('updatedAt');
    expect(doc.stages[0]?.slots[0]?.beatmap?.coverUrl).toBeUndefined();

    const restored = fromTournamentDocument(doc, { id: 'ab12cd' });
    expect(restored.id).toBe('ab12cd');
    expect(restored.version).toBe(10);
    expect(restored.stages[0]?.slots[0]?.beatmap?.title).toBe('Track');
  });

  it('validates the full example JSON files in examples/', () => {
    for (const file of ['examples/tournament.sample.json', 'examples/tournament.from-bracket.json']) {
      const raw = JSON.parse(readFileSync(resolve(process.cwd(), file), 'utf8')) as unknown;
      const parsed = parseTournamentDocument(raw);
      if (!parsed.success) {
        throw new Error(`${file} failed validation:\n${JSON.stringify(parsed.error.issues, null, 2)}`);
      }
      expect(parsed.success).toBe(true);
    }
  });

  it('validates the full spec §12 JSON document with tracing, access, external, lobby and webhooks', () => {
    const specDoc = {
      title: 'osmaRef tournament',
      version: 10,
      name: 'osmaRef Invitational',
      abbreviation: 'OI',
      platform: 'stable',
      mode: 'osu',
      teamSize: 4,
      sync: { status: 'tracing', remote: { provider: 'mayumi', id: 'OI26' } },
      access: { owner: 9001, admins: [9002], referees: [9001, 9002, 9003] },
      teams: [
        {
          id: 0,
          name: 'Aster',
          captainUserId: 1001,
          seed: 1,
          members: [
            { userId: 1001, username: 'Aster' },
            { userId: 1002, username: 'Birch' },
          ],
        },
        {
          id: 1,
          name: 'Cedar',
          captainUserId: 1003,
          seed: 2,
          members: [
            { userId: 1003, username: 'Cedar' },
            { userId: 1004, username: 'Dahlia' },
          ],
        },
      ],
      stages: [
        {
          name: 'Group Stage',
          type: 'group',
          winCondition: 'score_v2',
          groups: [{ id: 0, name: 'Group A', teamIds: [0, 1] }],
          slots: [
            {
              category: 'NM',
              beatmapId: 1010101,
              beatmap: {
                title: 'Sample Track',
                artist: 'Sample Artist',
                mapper: 'Sample Mapper',
                difficultyName: 'Insane',
                beatmapsetId: 500001,
              },
            },
            { category: 'HD', beatmapId: 1010102, requiredMods: ['HD'] },
            { category: 'FM', beatmapId: 1010104, freemod: true },
            { category: 'TB', beatmapId: 1010103 },
          ],
          flow: {
            phases: [
              { action: 'ban', countPerTeam: 1, order: 'abab' },
              { action: 'pick', countPerTeam: 4, order: 'abab' },
            ],
            triggers: [
              {
                subject: 'red',
                threshold: 4,
                repeatEvery: 0,
                grantTo: 'opponent',
                action: 'protect',
                count: 1,
              },
            ],
          },
          matches: [
            {
              id: 'k7m2p9x4',
              type: 'match',
              groupId: 0,
              teamRedId: 0,
              teamBlueId: 1,
              roomMode: 'team_versus',
              refereeIds: [9001],
              scheduledAt: '2026-12-01T12:00:00.000Z',
              result: {
                scoreRed: 5,
                scoreBlue: 3,
                roomIds: [116000001],
                activeRoomId: 116000001,
                beatmaps: [
                  {
                    slotLabel: 'NM1',
                    beatmapId: 1010101,
                    winner: 'red',
                    scores: [{ userId: 1001, username: 'Aster', score: 820000, passed: true }],
                  },
                ],
              },
              external: {
                provider: 'mayumi',
                stageName: 'Group Stage',
                matchId: '8f14e45f-eaab-4c11-9d2a-1234567890ab',
                lobbyName: null,
                matchUrls: ['https://osu.ppy.sh/community/matches/116000001'],
              },
            },
            {
              id: 'q4n8v2c5',
              type: 'lobby',
              teamIds: [0, 1],
              roomMode: 'head_to_head',
              refereeIds: [],
              scheduledAt: '2026-12-02T12:00:00.000Z',
              result: { roomIds: [], activeRoomId: null, beatmaps: [] },
            },
          ],
        },
      ],
      automation: { beatmap_completed: [{ type: 'result' }] },
      webhooks: [
        {
          kind: 'discord',
          name: 'Results',
          url: 'https://discord.com/api/webhooks/000000000000000000/example-token',
          triggers: ['beatmap_completed', 'match_finished'],
        },
      ],
      winByRules: [],
    };
    const parsed = TournamentDocumentSchema.safeParse(specDoc);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues, null, 2));
    expect(parsed.success).toBe(true);
    expect(parsed.data.webhooks[0]?.url).toContain('example-token');
  });

  it('rejects documents from older versions (v7)', () => {
    const legacy = {
      title: 'osmaRef tournament',
      schemaVersion: 7,
      name: 'Legacy',
      abbreviation: 'LEG',
      platform: 'stable',
      mode: 'osu',
      sync: { status: 'local' },
      teams: [],
      stages: [],
    };
    const parsedLegacy = parseTournamentDocument(legacy);
    expect(parsedLegacy.success).toBe(false);
    if (!parsedLegacy.success) {
      expect(parsedLegacy.error.issues.some((i) => i.path[0] === 'version')).toBe(true);
    }
    const oldLocal = parseTournament({ ...createEmptyTournament('Old'), version: 7 });
    expect(oldLocal.success).toBe(false);
    if (!oldLocal.success) {
      expect(oldLocal.error.issues.some((i) => i.path[0] === 'version')).toBe(true);
    }
  });

  it('omits empty automation object when exporting to portable document', () => {
    const doc = toTournamentDocument(createEmptyTournament('EmptyAuto'));
    expect(doc.automation).toBeUndefined();
    const parsed = parseTournamentDocument(doc);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.automation).toBeUndefined();
  });

  it('normalizes abbreviation, requires UTC Z timestamp, and checks lobby/flow/slot boundaries', () => {
    const t = createEmptyTournament('Abcdefghijkl');
    expect(t.abbreviation).toBe('ABCDEFGHIJ');

    const badTime = createEmptyTournament('Time');
    badTime.stages[0]!.matches = [{ ...twoTeamMatch(), scheduledAt: '2026-12-01T12:00:00+08:00' }];
    const timeRes = TournamentSchema.safeParse(badTime);
    expect(timeRes.success).toBe(false);
    if (!timeRes.success) {
      expect(timeRes.error.issues.some((i) => i.path.includes('scheduledAt'))).toBe(true);
    }

    const emptyLobby = createEmptyTournament('Lobby0');
    emptyLobby.stages[0]!.matches = [{ ...lobbyMatch(), teamIds: [] }];
    expect(TournamentSchema.safeParse(emptyLobby).success).toBe(false);

    const oneTeamLobby = createEmptyTournament('Lobby1');
    oneTeamLobby.stages[0]!.matches = [{ ...lobbyMatch(), teamIds: [0] }];
    expect(TournamentSchema.safeParse(oneTeamLobby).success).toBe(true);

    const noPickFlow = createEmptyTournament('NoPick');
    noPickFlow.stages[0]!.flow = {
      phases: [{ action: 'ban', countPerTeam: 1, order: 'aabb' }],
      triggers: [],
    };
    const noPickRes = TournamentSchema.safeParse(noPickFlow);
    expect(noPickRes.success).toBe(false);
    if (!noPickRes.success) {
      expect(noPickRes.error.issues.some((i) => i.message.includes('pick phase'))).toBe(true);
    }

    const emptyPhases = createEmptyTournament('EmptyPhases');
    emptyPhases.stages[0]!.flow = { phases: [], triggers: [] };
    expect(TournamentSchema.safeParse(emptyPhases).success).toBe(false);

    const numericCat = createEmptyTournament('NumCat');
    numericCat.stages[0]!.slots = [stableSlot({ category: '123', beatmapId: 1 })];
    expect(TournamentSchema.safeParse(numericCat).success).toBe(false);

    const badKoEmptyGroups = createEmptyTournament('KoEmptyGroups');
    (badKoEmptyGroups.stages[0] as Record<string, unknown>)['groups'] = [];
    const koRes = TournamentSchema.safeParse(badKoEmptyGroups);
    expect(koRes.success).toBe(false);
    if (!koRes.success) {
      expect(koRes.error.issues.some((i) => i.path.includes('groups'))).toBe(true);
    }

    const dupAccess = createEmptyTournament('DupAccess');
    dupAccess.access = { owner: 1, admins: [2, 2], referees: [3, 3] };
    const accessIssues = validateTournamentReferences(dupAccess);
    expect(accessIssues.some((i) => i.path.includes('admins'))).toBe(true);
    expect(accessIssues.some((i) => i.path.includes('referees'))).toBe(true);

    const crossStageDupMatch = createEmptyTournament('DupMatchCross');
    crossStageDupMatch.stages.push(structuredClone(crossStageDupMatch.stages[0]!));
    crossStageDupMatch.stages[0]!.matches = [twoTeamMatch('a1b2c3d4')];
    crossStageDupMatch.stages[1]!.matches = [twoTeamMatch('a1b2c3d4')];
    expect(validateTournamentReferences(crossStageDupMatch).some((i) => i.message.includes('duplicate match id'))).toBe(true);

    const lazerFsEmptyAllowed = createEmptyTournament('LazerFs');
    lazerFsEmptyAllowed.platform = 'lazer';
    delete lazerFsEmptyAllowed.stages[0]!.winCondition;
    lazerFsEmptyAllowed.stages[0]!.slots = [
      { category: 'FM', beatmapId: 42, rulesetId: null, requiredMods: [], beatmap: null, freestyle: true, allowedMods: [] },
    ];
    expect(TournamentSchema.safeParse(lazerFsEmptyAllowed).success).toBe(true);

    const lazerFreemodFalse = createEmptyTournament('LazerFreemod');
    lazerFreemodFalse.platform = 'lazer';
    delete lazerFreemodFalse.stages[0]!.winCondition;
    lazerFreemodFalse.stages[0]!.slots = [
      { category: 'FM', beatmapId: 43, rulesetId: null, requiredMods: [], beatmap: null, freemod: false },
    ];
    expect(TournamentSchema.safeParse(lazerFreemodFalse).success).toBe(false);
  });
});

describe('cross-field validation rules (§11)', () => {
  it('1. enforces unique team ids, member userIds, and captain membership', () => {
    const t = createEmptyTournament('Teams');
    t.teams = [
      { id: 0, name: 'A', captainUserId: 99, seed: null, members: [{ userId: 1, username: 'a' }] },
      { id: 0, name: 'B', captainUserId: null, seed: null, members: [{ userId: 2, username: 'b' }, { userId: 2, username: 'b2' }] },
    ];
    const messages = validateTournamentReferences(t).map((i) => i.message).join('\n');
    expect(messages).toMatch(/duplicate team id/);
    expect(messages).toMatch(/appears twice/);
    expect(messages).toMatch(/not a member/);
  });

  it('2. forbids groups on knockout stages and requires match.groupId === null', () => {
    const t = createEmptyTournament('KO');
    (t.stages[0] as Record<string, unknown>)['groups'] = [{ id: 0, name: 'G', teamIds: [0] }];
    t.stages[0]!.matches = [{ ...twoTeamMatch(), groupId: 0 }];
    const messages = validateTournamentReferences(t).map((i) => i.message).join('\n');
    expect(messages).toMatch(/knockout stages cannot define groups/);
    expect(messages).toMatch(/must have groupId null/);
    expect(TournamentSchema.safeParse(t).success).toBe(false);
  });

  it('3. enforces group id uniqueness and team assignment uniqueness in group stages', () => {
    const t = createEmptyTournament('Group');
    t.stages[0] = {
      ...t.stages[0]!,
      type: 'group',
      groups: [
        { id: 0, name: 'A', teamIds: [0, 0] },
        { id: 0, name: 'B', teamIds: [0, 99] },
      ],
    };
    const messages = validateTournamentReferences(t).map((i) => i.message).join('\n');
    expect(messages).toMatch(/duplicate group id 0/);
    expect(messages).toMatch(/appears twice in group/);
    expect(messages).toMatch(/multiple groups/);
    expect(messages).toMatch(/unknown team 99/);
  });

  it('4. enforces unique beatmapId and platform-specific slot mod fields', () => {
    const stable = createEmptyTournament('Stable');
    stable.stages[0]!.slots = [
      stableSlot({ beatmapId: 42 }),
      { category: 'HD', beatmapId: 42, beatmap: null, rulesetId: null, requiredMods: [], allowedMods: ['HD'], freestyle: true },
    ];
    const stableMsgs = validateTournamentReferences(stable).map((i) => i.message).join('\n');
    expect(stableMsgs).toMatch(/appears twice/);
    expect(stableMsgs).toMatch(/allowedMods is not allowed on the stable platform/);
    expect(stableMsgs).toMatch(/freestyle is not allowed on the stable platform/);

    const lazer = createEmptyTournament('Lazer');
    lazer.platform = 'lazer';
    delete lazer.stages[0]!.winCondition;
    lazer.stages[0]!.slots = [
      { category: 'FM', beatmapId: 1, beatmap: null, rulesetId: null, requiredMods: [], freemod: true, allowedMods: ['HD'], freestyle: true },
    ];
    const lazerMsgs = validateTournamentReferences(lazer).map((i) => i.message).join('\n');
    expect(lazerMsgs).toMatch(/freemod is not allowed on the lazer platform/);
    expect(lazerMsgs).toMatch(/freestyle slots cannot also declare allowed mods/);
  });

  it('4b. rejects osmaref-cover paths in portable documents', () => {
    const t = createEmptyTournament('Cover');
    t.stages[0]!.slots = [
      stableSlot({
        beatmapId: 10,
        beatmap: {
          title: 'Song',
          artist: 'Art',
          mapper: 'Map',
          difficultyName: 'Diff',
          beatmapsetId: 1,
          coverUrl: 'osmaref-cover://cover/abc/10.jpg',
        },
      }),
    ];
    const docRaw = {
      title: TOURNAMENT_DOCUMENT_TITLE,
      version: TOURNAMENT_SCHEMA_VERSION,
      name: t.name,
      abbreviation: t.abbreviation,
      platform: t.platform,
      mode: t.mode,
      teamSize: t.teamSize,
      sync: t.sync,
      teams: t.teams,
      stages: t.stages,
      webhooks: [],
      winByRules: [],
    };
    expect(parseTournamentDocument(docRaw).success).toBe(false);
  });

  it('5. forbids winCondition on lazer stages', () => {
    const t = createEmptyTournament('LazerWC');
    t.platform = 'lazer';
    t.stages[0]!.winCondition = 'score_v2';
    expect(TournamentSchema.safeParse(t).success).toBe(false);
    delete t.stages[0]!.winCondition;
    expect(TournamentSchema.safeParse(t).success).toBe(true);
  });

  it('6 & 7. restricts flow === null to pure lobby stages and validates pick sum & trigger threshold', () => {
    const lobbyStage = createEmptyTournament('LobbyStage');
    lobbyStage.stages[0]!.flow = null;
    lobbyStage.stages[0]!.matches = [lobbyMatch()];
    expect(TournamentSchema.safeParse(lobbyStage).success).toBe(true);

    lobbyStage.stages[0]!.matches = [twoTeamMatch()];
    expect(TournamentSchema.safeParse(lobbyStage).success).toBe(false);

    const overflow = createEmptyTournament('Overflow');
    overflow.stages[0]!.flow = {
      phases: [{ action: 'pick', countPerTeam: 10, order: 'abab' }, { action: 'pick', countPerTeam: 6, order: 'abab' }],
      triggers: [],
    };
    expect(TournamentSchema.safeParse(overflow).success).toBe(false);

    const badThreshold = createEmptyTournament('Threshold');
    badThreshold.stages[0]!.flow = {
      phases: [{ action: 'pick', countPerTeam: 2, order: 'abab' }],
      triggers: [{ subject: 'red', threshold: 6, repeatEvery: 0, grantTo: 'opponent', action: 'ban', count: 1 }],
    };
    expect(TournamentSchema.safeParse(badThreshold).success).toBe(false);
  });

  it('8, 9, 10. enforces unique match ids, valid team modes, unique refs, valid group membership', () => {
    const t = createEmptyTournament('Matches');
    t.teams.push({ id: 2, name: 'Team 3', captainUserId: null, seed: null, members: [] });
    t.stages[0] = {
      ...t.stages[0]!,
      type: 'group',
      groups: [{ id: 0, name: 'Group A', teamIds: [0, 1] }],
      matches: [
        { ...twoTeamMatch('a1b2c3d4'), groupId: 0, teamRedId: 0, teamBlueId: 2, refereeIds: [1, 1] },
        { ...twoTeamMatch('a1b2c3d4'), groupId: null, teamRedId: 0, teamBlueId: 0 },
      ],
    };
    const messages = validateTournamentReferences(t).map((i) => i.message).join('\n');
    expect(messages).toMatch(/duplicate match id/);
    expect(messages).toMatch(/duplicate referee userId 1/);
    expect(messages).toMatch(/outside group/);
    expect(messages).toMatch(/more than once/);

    t.platform = 'lazer';
    delete t.stages[0]!.winCondition;
    t.stages[0]!.matches = [{ ...twoTeamMatch(), roomMode: 'tag_team_versus' }];
    expect(TournamentSchema.safeParse(t).success).toBe(false);
  });

  it('11 & 12. validates activeRoomId in roomIds, forbids lobby scores/winner, forbids score userId === 0', () => {
    const badActive = createEmptyTournament('ActiveRoom');
    badActive.stages[0]!.matches = [
      {
        ...twoTeamMatch(),
        result: { scoreRed: 1, scoreBlue: 0, roomIds: [100], activeRoomId: 200, beatmaps: [] },
      },
    ];
    expect(TournamentSchema.safeParse(badActive).success).toBe(false);

    const badZeroUser = createEmptyTournament('ZeroUser');
    badZeroUser.stages[0]!.matches = [
      {
        ...twoTeamMatch(),
        result: {
          scoreRed: 1,
          scoreBlue: 0,
          roomIds: [],
          activeRoomId: null,
          beatmaps: [{ slotLabel: 'NM1', beatmapId: 1, winner: 'red', scores: [{ userId: 0, username: 'x', score: 100, passed: true }] }],
        },
      },
    ];
    expect(TournamentSchema.safeParse(badZeroUser).success).toBe(false);

    const badLobby = createEmptyTournament('BadLobby');
    badLobby.stages[0]!.matches = [
      { ...lobbyMatch(), result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] } } as unknown as typeof badLobby.stages[0]['matches'][0],
    ];
    const badLobbyRes = TournamentSchema.safeParse(badLobby);
    expect(badLobbyRes.success).toBe(false);
    if (!badLobbyRes.success) {
      expect(badLobbyRes.error.issues.some((i) => i.path.includes('scoreRed') || i.path.includes('scoreBlue'))).toBe(true);
    }

    const badLobbyForfeit = createEmptyTournament('BadLobbyForfeit');
    badLobbyForfeit.stages[0]!.matches = [
      { ...lobbyMatch(), result: { forfeit: 'red', roomIds: [], activeRoomId: null, beatmaps: [{ slotLabel: 'NM', beatmapId: 1, winner: 'red', scores: [] }] } } as unknown as typeof badLobbyForfeit.stages[0]['matches'][0],
    ];
    const badForfeitRes = TournamentSchema.safeParse(badLobbyForfeit);
    expect(badForfeitRes.success).toBe(false);
    if (!badForfeitRes.success) {
      expect(badForfeitRes.error.issues.some((i) => i.path.includes('forfeit') || i.path.includes('winner'))).toBe(true);
    }
  });

  it('13. enforces sync status and remote provider pairing', () => {
    const tracingNoRemote = createEmptyTournament('S1');
    tracingNoRemote.sync = { status: 'tracing' };
    expect(TournamentSchema.safeParse(tracingNoRemote).success).toBe(false);

    const tracingWrongProvider = createEmptyTournament('S2');
    tracingWrongProvider.sync = { status: 'tracing', remote: { provider: 'osmaref', id: 'x' } };
    expect(TournamentSchema.safeParse(tracingWrongProvider).success).toBe(false);

    const syncWrongProvider = createEmptyTournament('S3');
    syncWrongProvider.sync = { status: 'sync', remote: { provider: 'mayumi', id: 'x' } };
    expect(TournamentSchema.safeParse(syncWrongProvider).success).toBe(false);

    const localWithMayumi = createEmptyTournament('S4');
    localWithMayumi.sync = { status: 'local', remote: { provider: 'mayumi', id: 'OI26' } };
    expect(TournamentSchema.safeParse(localWithMayumi).success).toBe(true);
  });

  it('14. validates winByRules uniqueness, built-in conflict, and document reference completeness', () => {
    const base = toTournamentDocument(createEmptyTournament('WinBy'));
    base.stages[0]!.winByRuleId = 'custom:acc';
    expect(parseTournamentDocument(base).success).toBe(false);

    base.winByRules = [
      { id: BUILTIN_WIN_BY_RULE_ID, name: 'Bad', scoreboard: true, source: 'export default () => null;' },
    ];
    expect(parseTournamentDocument(base).success).toBe(false);

    base.winByRules = [
      { id: 'custom:acc', name: 'Acc', scoreboard: true, source: 'export default () => null;' },
    ];
    expect(parseTournamentDocument(base).success).toBe(true);

    base.winByRules.push({ id: 'custom:acc', name: 'Dup', scoreboard: true, source: 'export default () => null;' });
    expect(parseTournamentDocument(base).success).toBe(false);
  });
});

describe('slot label helpers', () => {
  it('derives labels, looks up slots and parses sequences', () => {
    const stage = {
      slots: [
        stableSlot({ category: 'NM', beatmapId: 1 }),
        stableSlot({ category: 'NM', beatmapId: 2 }),
        stableSlot({ category: '4K', beatmapId: 3 }),
        stableSlot({ category: 'TB', beatmapId: 4 }),
      ],
    };
    expect(findSlotByLabel(stage, 'nm1')?.beatmapId).toBe(1);
    expect(findSlotByLabel(stage, 'NM2')?.beatmapId).toBe(2);
    expect(findSlotByLabel(stage, '4k')?.beatmapId).toBe(3);
    expect(findSlotByLabel(stage, 'tb')?.beatmapId).toBe(4);
    expect(normalizeSlotLabel(' hd 1 ')).toBe('HD 1');
    expect(slotLabelSequence('HB2')).toBe('2');
    expect(slotLabelSequence('TB')).toBe('');
    expect(composeSlotLabel('NM', '3')).toBe('NM3');
  });
});
