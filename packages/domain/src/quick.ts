import {
  BUILTIN_WIN_BY_RULE_ID,
  TOURNAMENT_SCHEMA_VERSION,
  TournamentSchema,
  createMatchId,
  emptyAutomationMessages,
  type Match,
  type MatchFlow,
  type Platform,
  type Stage,
  type Tournament,
  type TournamentMode,
  type TransportKind,
} from '@osmaref/contracts';

/** Best-of used by a quick room that has no tournament configuration. */
export const DEFAULT_QUICK_BEST_OF = 9;

export interface QuickRoomOptions {
  name: string;
  /** Optional for Bancho IRC; the Referee Hub requires one. */
  beatmapId?: number | null;
  rulesetId: number;
  matchType: 'head_to_head' | 'team_versus';
  transport: TransportKind;
  bestOf: number;
  referee?: { userId: number; username: string } | null;
  now?: Date;
}

const RULESET_MODES: TournamentMode[] = ['osu', 'taiko', 'catch', 'mania'];

/**
 * Builds the throw-away configuration behind a "quick room".
 */
export function buildQuickTournament(options: QuickRoomOptions): Tournament {
  const now = (options.now ?? new Date()).toISOString();
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const bestOf = normalizeBestOf(options.bestOf);
  const beatmapId =
    options.beatmapId && options.beatmapId > 0 ? Math.round(options.beatmapId) : null;
  const mode = RULESET_MODES[options.rulesetId] ?? 'osu';
  const platform: Platform = options.transport === 'referee_hub' ? 'lazer' : 'stable';

  const flow: MatchFlow = {
    phases: [
      {
        action: 'pick',
        countPerTeam: Math.max(1, Math.min(15, Math.floor((bestOf - 1) / 2))),
        order: 'abab',
      },
    ],
    triggers: [],
  };
  const match: Match = {
    id: createMatchId(),
    type: 'match',
    groupId: null,
    teamRedId: 0,
    teamBlueId: 1,
    refereeIds:
      options.referee && Number.isInteger(options.referee.userId) && options.referee.userId > 0
        ? [options.referee.userId]
        : [],
    scheduledAt: now,
    result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
    roomMode: options.matchType,
  };
  const rulesetId =
    options.rulesetId >= 0 && options.rulesetId <= 3 ? options.rulesetId : null;
  const stage: Stage = {
    name: 'Quick room',
    type: 'knockout',
    ...(platform === 'stable' ? { winCondition: 'score_v2' as const } : {}),
    winByRuleId: BUILTIN_WIN_BY_RULE_ID,
    slots: beatmapId
      ? [
          platform === 'stable'
            ? {
                category: 'NM',
                beatmapId,
                beatmap: null,
                rulesetId,
                requiredMods: [],
                freemod: false,
              }
            : {
                category: 'NM',
                beatmapId,
                beatmap: null,
                rulesetId,
                requiredMods: [],
                allowedMods: [],
                freestyle: false,
              },
        ]
      : [],
    flow,
    matches: [match],
  };

  const tournament: Tournament = {
    version: TOURNAMENT_SCHEMA_VERSION,
    id: `adhoc_${suffix}`,
    name: (options.name ?? '').trim().slice(0, 120) || 'Quick room',
    abbreviation: 'QUICK',
    platform,
    mode,
    teamSize: 4,
    sync: { status: 'local' },
    teams: [
      { id: 0, name: 'Team 1', captainUserId: null, seed: null, members: [] },
      { id: 1, name: 'Team 2', captainUserId: null, seed: null, members: [] },
    ],
    stages: [stage],
    automation: emptyAutomationMessages(),
    webhooks: [],
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };

  return TournamentSchema.parse(tournament);
}

export function normalizeBestOf(value: number): number {
  const rounded = Number.isFinite(value) ? Math.round(value) : 3;
  const clamped = Math.min(31, Math.max(3, rounded));
  return clamped % 2 === 0 ? Math.min(31, clamped + 1) : clamped;
}
