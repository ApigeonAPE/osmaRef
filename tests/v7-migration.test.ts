import { describe, expect, it } from 'vitest';
import {
  BUILTIN_WIN_BY_RULE_ID,
  MATCH_ID_PATTERN,
  MatchSessionSchema,
  TournamentSchema,
  isV7TournamentInput,
  migrateV7SessionToV10,
  migrateV7TournamentToV10,
  parseTournamentDocument,
  toTournamentDocument,
} from '@osmaref/contracts';

function makeV7StableTournament(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 7,
    id: 'a1b2c3',
    name: 'Legacy Cup',
    abbreviation: 'LC26',
    platform: 'stable',
    mode: 'osu',
    teamSize: 2,
    teams: [
      {
        id: 0,
        name: 'Alpha',
        captainUserId: 1001,
        members: [{ userId: 1001, username: 'AlphaCap' }],
        seed: 1,
      },
      {
        id: 1,
        name: 'Beta',
        captainUserId: 2001,
        members: [{ userId: 2001, username: 'BetaCap' }],
        seed: 2,
      },
    ],
    stages: [
      {
        id: 'stg_ko',
        name: 'Finals',
        order: 1,
        type: 'knockout',
        groups: [],
        bestOf: 5,
        winCondition: 'score_v2',
        winByRuleId: 'custom_rule_1',
        slots: [
          {
            id: 'sl_1',
            label: 'NM1',
            category: 'NM',
            beatmapId: 101,
            beatmap: {
              id: 101,
              title: 'Map 1',
              artist: 'Artist 1',
              mapper: 'Mapper 1',
              difficultyName: 'Insane',
              mode: 'osu',
              beatmapsetId: 10,
              beatmapUrl: 'https://osu.ppy.sh/b/101',
              coverUrl: 'osmaref-cover://cover/a1b2c3/101.jpg',
            },
            rulesetId: null,
            requiredMods: ['NF'],
            allowedMods: ['HD'],
            freestyle: true,
            freemod: true,
            note: 'legacy note',
          },
          {
            id: 'sl_2',
            label: 'NM2',
            category: 'NM',
            beatmapId: 102,
            beatmap: null,
            rulesetId: 0,
            requiredMods: [],
            allowedMods: [],
            freestyle: false,
            freemod: false,
          },
        ],
        flow: {
          id: 'flow_ko',
          name: 'KO Flow',
          phases: [
            { id: 'p_ban', action: 'ban', countPerTeam: 1, phaseOrder: 'abab' },
            { id: 'p_pick', action: 'pick', countPerTeam: 2, phaseOrder: 'abba' },
          ],
          triggers: [
            {
              id: 'trig_1',
              subject: 'team_two',
              threshold: 2,
              repeatEvery: null,
              grantTo: 'opponent',
              action: 'ban',
              count: 1,
            },
          ],
        },
        matches: [
          {
            id: 'match_legacy_1',
            type: 'match',
            groupId: 'grp_ignored',
            teamRedId: 0,
            teamBlueId: 1,
            refereeIds: [9001],
            scheduledAt: '2026-05-01T12:00:00.000Z',
            notes: 'legacy match note',
            roomMode: 'team_versus',
            result: {
              scoreRed: 3,
              scoreBlue: 1,
              roomIds: [555],
              activeRoomId: 666,
              beatmaps: [
                {
                  slotLabel: 'NM1',
                  beatmapId: 101,
                  winner: 'team_one',
                  scores: [
                    { userId: 0, username: 'Unknown', score: 123456, passed: true },
                    { userId: 1001, username: 'AlphaCap', score: 500000, passed: true },
                  ],
                },
              ],
            },
            source: {
              provider: 'mayumi',
              stageName: 'Grand Finals',
              matchId: 'uuid-match-1',
              lobbyName: null,
              matchUrls: ['https://osu.ppy.sh/community/matches/555'],
            },
          },
          {
            id: 'k7m2p9x4',
            type: 'match',
            groupId: null,
            teamRedId: 1,
            teamBlueId: 0,
            refereeIds: [],
            scheduledAt: '2026-05-02T12:00:00.000Z',
            roomMode: 'team_versus',
            result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
          },
        ],
      },
      {
        id: 'stg_grp',
        name: 'Qualifiers',
        order: 0,
        type: 'group',
        groups: [{ id: 'grp_a', name: 'Group A', teamIds: [0, 1, 99] }],
        bestOf: 1,
        winCondition: 'score_v2',
        winByRuleId: BUILTIN_WIN_BY_RULE_ID,
        slots: [
          {
            id: 'sl_q1',
            label: 'NM1',
            category: 'NM',
            beatmapId: 201,
            beatmap: null,
            rulesetId: null,
            requiredMods: [],
            allowedMods: [],
            freestyle: false,
            freemod: false,
          },
        ],
        flow: { id: 'flow_q', name: 'Lobby Flow', phases: [], triggers: [] },
        matches: [
          {
            id: 'lobby_legacy',
            type: 'lobby',
            groupId: 'grp_a',
            teamIds: [0, 1],
            refereeIds: [],
            scheduledAt: '2026-04-30T10:00:00.000Z',
            roomMode: 'head_to_head',
            result: {
              scoreRed: 0,
              scoreBlue: 0,
              roomIds: [777],
              activeRoomId: 777,
              beatmaps: [
                {
                  slotLabel: 'NM1',
                  beatmapId: 201,
                  winner: 'team_two',
                  scores: [{ userId: 1001, username: 'AlphaCap', score: 400000, passed: true }],
                },
              ],
            },
          },
        ],
      },
    ],
    automation: {
      match_created: [],
      beatmap_started: [],
      beatmap_completed: [{ type: 'result' }],
      match_finished: [],
      action_applied: [],
    },
    webhooks: [],
    revision: 4,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-15T00:00:00.000Z',
    source: {
      provider: 'mayumi',
      remoteId: 'mayumi:LC26',
      remoteRevision: null,
      etag: null,
      importedAt: '2026-04-01T00:00:00.000Z',
      tracing: true,
    },
    ...overrides,
  };
}

describe('v7 to v10 migration', () => {
  it('detects legacy v7 inputs accurately', () => {
    expect(isV7TournamentInput({ schemaVersion: 7 })).toBe(true);
    expect(isV7TournamentInput({ schemaVersion: 7, version: 10 })).toBe(false);
    expect(isV7TournamentInput({ schemaVersion: 6 })).toBe(false);
    expect(isV7TournamentInput(null)).toBe(false);
  });

  it('migrates a complex stable v7 tournament losslessly and satisfies v10 document validation', () => {
    const raw = makeV7StableTournament();
    const { tournament, winByRules, notes, context } = migrateV7TournamentToV10(raw, {
      preserveLocalCoverUrls: false,
      resolveWinByRule: (id) =>
        id === 'custom_rule_1'
          ? {
              id,
              name: 'Custom',
              scoreboard: true,
              source: '// @name Custom\n// @scoreboard enable\nexport default () => "red";',
            }
          : null,
    });

    expect(TournamentSchema.safeParse(tournament).success).toBe(true);
    expect(tournament.version).toBe(10);
    expect(tournament.sync).toEqual({
      status: 'tracing',
      remote: { provider: 'mayumi', id: 'LC26' },
    });
    expect(winByRules.map((rule) => rule.id)).toEqual(['custom_rule_1']);
    expect(notes).toEqual([]);

    // Stages are ordered by legacy `order`.
    expect(tournament.stages.map((stage) => stage.name)).toEqual(['Qualifiers', 'Finals']);

    // Group stage: string groupId mapped to integer, invalid team pruned, pure lobby flow -> null.
    const qual = tournament.stages[0]!;
    expect(qual.type).toBe('group');
    if (qual.type !== 'group') throw new Error('expected group stage');
    expect(qual.groups).toEqual([{ id: 0, name: 'Group A', teamIds: [0, 1] }]);
    expect(qual.flow).toBeNull();
    const lobby = qual.matches[0]!;
    expect(lobby.type).toBe('lobby');
    expect(lobby.groupId).toBe(0);
    expect(lobby.id).toMatch(MATCH_ID_PATTERN);
    expect('scoreRed' in lobby.result).toBe(false);
    expect('scoreBlue' in lobby.result).toBe(false);
    expect('winner' in lobby.result.beatmaps[0]!).toBe(false);

    // Knockout stage: no `groups` key, groupId null, stable-only mod fields, cover stripped.
    const finals = tournament.stages[1]!;
    expect(finals.type).toBe('knockout');
    expect('groups' in finals).toBe(false);
    expect(finals.winCondition).toBe('score_v2');
    const slot0 = finals.slots[0]!;
    expect(slot0.freemod).toBe(true);
    expect('allowedMods' in slot0).toBe(false);
    expect('freestyle' in slot0).toBe(false);
    expect(slot0.beatmap?.coverUrl).toBeUndefined();

    // Flow phases/triggers migrated without ids.
    expect(finals.flow?.phases).toEqual([
      { action: 'ban', countPerTeam: 1, order: 'abab' },
      { action: 'pick', countPerTeam: 2, order: 'abba' },
    ]);
    expect(finals.flow?.triggers).toEqual([
      { subject: 'blue', threshold: 2, repeatEvery: 0, grantTo: 'opponent', action: 'ban', count: 1 },
    ]);

    // Match ids: invalid regenerated, valid 8-char preserved.
    const legacyMatch = finals.matches[0]!;
    const validMatch = finals.matches[1]!;
    expect(legacyMatch.id).toMatch(MATCH_ID_PATTERN);
    expect(legacyMatch.id).not.toBe('match_legacy_1');
    expect(validMatch.id).toBe('k7m2p9x4');
    expect(legacyMatch.groupId).toBeNull();
    expect(legacyMatch.external?.stageName).toBe('Grand Finals');
    expect(legacyMatch.result.roomIds).toEqual([555, 666]);
    expect(legacyMatch.result.activeRoomId).toBe(666);
    if (legacyMatch.type !== 'match') throw new Error('expected match');
    expect(legacyMatch.result.beatmaps[0]?.winner).toBe('red');
    expect(legacyMatch.result.beatmaps[0]?.scores[0]?.userId).toBeNull();
    expect(legacyMatch.result.beatmaps[0]?.scores[1]?.userId).toBe(1001);

    // Portable document check (all §11 rules).
    const doc = toTournamentDocument(tournament, winByRules);
    expect(parseTournamentDocument(doc).success).toBe(true);

    // Context records mappings for session migration.
    expect(context.matchIdMap.get('match_legacy_1')).toBe(legacyMatch.id);
    expect(context.stageByOldMatchId.get('match_legacy_1')?.phaseIdToStepId.get('p_ban')).toBe('phase:0');
    expect(context.stageByOldMatchId.get('match_legacy_1')?.triggerIdToIndex.get('trig_1')).toBe('0');
    expect(context.stageByOldMatchId.get('lobby_legacy')?.slotLabelMap.get('NM1')).toBe('NM');
  });

  it('migrates lazer platform fields without freemod or winCondition and preserves local covers when requested', () => {
    const raw = makeV7StableTournament({
      platform: 'lazer',
      source: {
        provider: 'mayumi',
        remoteId: 'mayumi:LZ26',
        remoteRevision: null,
        etag: null,
        importedAt: '2026-04-01T00:00:00.000Z',
        tracing: false,
      },
    });
    const { tournament, notes } = migrateV7TournamentToV10(raw, { preserveLocalCoverUrls: true });
    expect(tournament.sync).toEqual({
      status: 'local',
      remote: { provider: 'mayumi', id: 'LZ26' },
    });
    const finals = tournament.stages[1]!;
    expect('winCondition' in finals).toBe(false);
    const slot0 = finals.slots[0]!;
    // freestyle: true clears legacy allowedMods to satisfy v10 §11.
    expect(slot0.allowedMods).toEqual([]);
    expect(slot0.freestyle).toBe(true);
    expect('freemod' in slot0).toBe(false);
    expect(slot0.beatmap?.coverUrl).toBe('osmaref-cover://cover/a1b2c3/101.jpg');
    expect(notes.some((note) => note.includes('cleared allowedMods'))).toBe(true);

    // Non-freestyle lazer slot keeps allowedMods intact.
    const rawAllowed = makeV7StableTournament({ platform: 'lazer' });
    const stages = rawAllowed['stages'] as Record<string, unknown>[];
    const slots = stages[0]!['slots'] as Record<string, unknown>[];
    slots[0]!['freestyle'] = false;
    const migratedAllowed = migrateV7TournamentToV10(rawAllowed, { preserveLocalCoverUrls: true });
    expect(migratedAllowed.tournament.stages[1]!.slots[0]!.allowedMods).toEqual(['HD']);
  });

  it('adds a pick phase derived from bestOf when a match stage has no picks', () => {
    const raw = makeV7StableTournament();
    const stages = raw['stages'] as Record<string, unknown>[];
    stages[0]!['flow'] = { id: 'f', name: 'Empty', phases: [], triggers: [] };
    stages[0]!['bestOf'] = 7;

    const { tournament, notes } = migrateV7TournamentToV10(raw, {
      preserveLocalCoverUrls: true,
    });
    expect(tournament.stages[1]!.flow?.phases).toEqual([
      { action: 'pick', countPerTeam: 3, order: 'abab' },
    ]);
    expect(notes.some((note) => note.includes('added missing pick phase'))).toBe(true);
  });

  it('migrates v7 sessions including configSnapshot, matchId, queue, triggers and single-slot label', () => {
    const rawTournament = makeV7StableTournament();
    const { context, tournament } = migrateV7TournamentToV10(rawTournament, {
      preserveLocalCoverUrls: true,
    });
    const newMatchId = context.matchIdMap.get('match_legacy_1')!;
    const contexts = new Map([[tournament.id, context]]);

    const rawSession = {
      id: 'sess_v6',
      tournamentId: tournament.id,
      matchId: 'match_legacy_1',
      tournamentRevision: 4,
      matchName: 'Alpha vs Beta',
      teamOneId: '0',
      teamTwoId: '1',
      configSnapshot: rawTournament,
      winBy: null,
      rulesetId: 0,
      matchType: 'team_versus',
      transport: 'irc',
      status: 'active',
      phase: 'pick',
      bestOf: 5,
      queue: [
        { id: 'q1', stepId: 'p_ban', kind: 'ban', side: 'team_one', index: 1, count: 1 },
        { id: 'q2', stepId: 'trigger:trig_1', kind: 'ban', side: 'team_one', index: 1, count: 1 },
      ],
      flowTriggers: [
        {
          id: 'trig_1',
          subject: 'team_two',
          threshold: 2,
          repeatEvery: null,
          grantTo: 'opponent',
          action: 'ban',
          count: 1,
        },
      ],
      triggerCounts: { trig_1: 1 },
      cursor: 0,
      wins: { team_one: 0, team_two: 0 },
      firstTeamsSet: true,
      actions: [],
      results: [],
      matchPlayers: [],
      currentSlotLabel: null,
      currentBeatmapId: null,
      roomId: '555',
      roomName: 'LC26: (Alpha) vs (Beta)',
      chatOnly: false,
      needsReview: [],
      committedAt: null,
      closedAt: null,
      createdAt: '2026-05-01T11:50:00.000Z',
      updatedAt: '2026-05-01T12:00:00.000Z',
    };

    const migrated = migrateV7SessionToV10(rawSession, contexts);
    expect(migrated.changed).toBe(true);
    const parsed = MatchSessionSchema.parse(migrated.data);
    expect(parsed.matchId).toBe(newMatchId);
    expect(parsed.configSnapshot?.version).toBe(10);
    expect(parsed.configSnapshot?.stages[1]?.matches[0]?.id).toBe(newMatchId);
    expect(parsed.queue.map((item) => item.stepId)).toEqual(['phase:0', 'trigger:0']);
    expect(parsed.flowTriggers).toEqual([
      { subject: 'blue', threshold: 2, repeatEvery: 0, grantTo: 'opponent', action: 'ban', count: 1 },
    ]);
    expect(parsed.triggerCounts).toEqual({ '0': 1 });

    // Single-slot label in a lobby session updates NM1 -> NM.
    const lobbySession = {
      ...rawSession,
      id: 'sess_lobby',
      matchId: 'lobby_legacy',
      matchKind: 'lobby',
      currentSlotLabel: 'NM1',
      actions: [{ id: 'a1', kind: 'pick', slotLabel: 'NM1', beatmapId: 201, at: '2026-04-30T10:01:00.000Z' }],
      results: [{ id: 'r1', slotLabel: 'NM1', beatmapId: 201, recordedAt: '2026-04-30T10:02:00.000Z' }],
    };
    const migratedLobby = migrateV7SessionToV10(lobbySession, contexts);
    const parsedLobby = MatchSessionSchema.parse(migratedLobby.data);
    expect(parsedLobby.currentSlotLabel).toBe('NM');
    expect(parsedLobby.actions[0]?.slotLabel).toBe('NM');
    expect(parsedLobby.results[0]?.slotLabel).toBe('NM');
  });

  it('sanitizes legacy-valid or dirty v7 fields instead of throwing on v10 parse', () => {
    const raw = {
      schemaVersion: 7,
      id: 'dirty1',
      name: 'Dirty v7',
      abbreviation: 'DRT',
      platform: 'stable',
      mode: 'osu',
      teamSize: 2,
      teams: [
        {
          id: 0,
          name: 'Alpha',
          captainUserId: 999,
          seed: 1,
          members: [
            { userId: 10, username: 'A1' },
            { userId: 10, username: 'A1-dup' },
          ],
        },
        {
          id: 1,
          name: 'Beta',
          captainUserId: 20,
          seed: 2,
          members: [{ userId: 20, username: 'B1' }],
        },
      ],
      stages: [
        {
          id: 's1',
          name: 'Groups',
          order: 0,
          type: 'group',
          groups: [
            { id: '0', name: 'G0', teamIds: [0, 0] },
            { id: 'g1', name: 'G1', teamIds: [0, 1] },
          ],
          bestOf: 31,
          winCondition: 'score_v2',
          winByRuleId: 'builtin:higher-score',
          slots: [
            {
              id: 'slot_1',
              label: 'NM1',
              category: 'NM',
              beatmapId: 1001,
              rulesetId: null,
              requiredMods: [],
              allowedMods: [],
              freestyle: false,
              freemod: false,
              beatmap: null,
            },
          ],
          flow: {
            id: 'f1',
            name: 'Flow',
            phases: [
              { id: 'p1', action: 'pick', countPerTeam: 10, phaseOrder: 'abab' },
              { id: 'p2', action: 'pick', countPerTeam: 10, phaseOrder: 'abab' },
            ],
            triggers: [
              {
                id: 't1',
                subject: 'team_one',
                threshold: 31,
                repeatEvery: null,
                grantTo: 'opponent',
                action: 'ban',
                count: 1,
              },
            ],
          },
          matches: [
            {
              id: 'old_m1',
              type: 'match',
              groupId: '0',
              teamRedId: 0,
              teamBlueId: 1,
              refereeIds: [5, 5],
              scheduledAt: '2026-06-01T12:00:00+08:00',
              roomMode: 'team_versus',
              result: {
                scoreRed: 1,
                scoreBlue: 0,
                roomIds: [500],
                activeRoomId: 500,
                beatmaps: [{ slotLabel: 'NM1', beatmapId: 1001, winner: 'team_one', scores: [] }],
              },
            },
            {
              id: 'same_team',
              type: 'match',
              groupId: null,
              teamRedId: 0,
              teamBlueId: 0,
              refereeIds: [],
              scheduledAt: '2026-06-01T14:00:00Z',
              roomMode: 'team_versus',
              result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
            },
          ],
        },
      ],
      automation: {
        match_created: [],
        beatmap_started: [],
        beatmap_completed: [],
        match_finished: [],
        action_applied: [],
      },
      webhooks: [],
      revision: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      source: null,
    };

    const migrated = migrateV7TournamentToV10(raw, { preserveLocalCoverUrls: true });
    expect(migrated.tournament.teams[0]!.members).toHaveLength(1);
    expect(migrated.tournament.teams[0]!.captainUserId).toBeNull();
    const stage = migrated.tournament.stages[0]!;
    expect(stage.type).toBe('group');
    if (stage.type !== 'group') throw new Error('expected group stage');
    expect(stage.groups[0]!.teamIds).toEqual([0]);
    expect(stage.groups[1]!.teamIds).toEqual([1]);
    expect(stage.flow!.phases.reduce((sum, p) => sum + p.countPerTeam, 0)).toBe(15);
    expect(stage.flow!.triggers[0]!.threshold).toBe(31);
    expect(stage.matches).toHaveLength(1);
    expect(stage.matches[0]!.refereeIds).toEqual([5]);
    expect(stage.matches[0]!.groupId).toBeNull();
    expect(stage.matches[0]!.scheduledAt).toBe('2026-06-01T04:00:00.000Z');
    expect(stage.matches[0]!.result.beatmaps[0]!.slotLabel).toBe('NM');
    expect(migrated.notes.length).toBeGreaterThan(0);
  });

  it('prefers snapshot context over modified parent tournament context when migrating sessions', () => {
    const oldSnapshot = {
      schemaVersion: 7,
      id: 'parent1',
      name: 'Snap Cup',
      abbreviation: 'SC',
      platform: 'stable',
      mode: 'osu',
      teamSize: 1,
      teams: [
        { id: 0, name: 'A', captainUserId: null, seed: null, members: [] },
        { id: 1, name: 'B', captainUserId: null, seed: null, members: [] },
      ],
      stages: [
        {
          id: 's1',
          name: 'Finals',
          order: 0,
          type: 'knockout',
          groups: [],
          bestOf: 3,
          winCondition: 'score_v2',
          winByRuleId: 'builtin:higher-score',
          slots: [
            { id: 'sl1', label: 'NM1', category: 'NM', beatmapId: 10, rulesetId: null, requiredMods: [], allowedMods: [], freestyle: false, freemod: false, beatmap: null },
          ],
          flow: { id: 'f1', name: 'Flow', phases: [{ id: 'p_snap', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }], triggers: [] },
          matches: [
            { id: 'deleted_in_parent', type: 'match', groupId: null, teamRedId: 0, teamBlueId: 1, refereeIds: [], scheduledAt: '2026-05-01T12:00:00.000Z', roomMode: 'team_versus', result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] } },
          ],
        },
      ],
      automation: { match_created: [], beatmap_started: [], beatmap_completed: [], match_finished: [], action_applied: [] },
      webhooks: [],
      revision: 1,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      source: null,
    };

    const parentContexts = new Map([
      ['parent1', { matchIdMap: new Map<string, string>(), stageByOldMatchId: new Map() }],
    ]);
    const rawSession = {
      id: 'sess_orphan_match',
      tournamentId: 'parent1',
      matchId: 'deleted_in_parent',
      tournamentRevision: 1,
      matchName: 'A vs B',
      teamOneId: '0',
      teamTwoId: '1',
      transport: 'irc',
      status: 'active',
      bestOf: 3,
      configSnapshot: oldSnapshot,
      queue: [{ id: 'q1', stepId: 'p_snap', kind: 'pick', side: 'team_one', index: 1, count: 1 }],
      currentSlotLabel: 'NM1',
      createdAt: '2026-05-01T11:50:00.000Z',
      updatedAt: '2026-05-01T12:00:00.000Z',
    };

    const res = migrateV7SessionToV10(rawSession, parentContexts);
    const parsed = MatchSessionSchema.parse(res.data);
    expect(parsed.matchId).toBe(parsed.configSnapshot?.stages[0]?.matches[0]?.id);
    expect(parsed.queue[0]?.stepId).toBe('phase:0');
    expect(parsed.currentSlotLabel).toBe('NM');

    // Second pass is idempotent.
    const second = migrateV7SessionToV10(res.data, parentContexts);
    expect(second.changed).toBe(false);
  });
});
