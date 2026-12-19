import { z } from 'zod';
import { BUILTIN_WIN_BY_RULE_ID } from './winby';

/**
 * Versioned tournament configuration (v10).
 *
 * `TournamentDocument` is the portable import/export and Sync carrier (no
 * machine-local id, revision, timestamps, or `osmaref-cover:` paths).
 * `Tournament` adds local SQLite metadata for in-app storage, IPC and sessions.
 * Files written by older versions are rejected.
 */

export const TOURNAMENT_DOCUMENT_TITLE = 'osmaRef tournament' as const;
export const TOURNAMENT_SCHEMA_VERSION = 10 as const;

/**
 * Local tournament ids are six random characters: digits plus lower-case
 * letters except `l`, which is easy to confuse with `1`. At least one digit
 * and one letter are guaranteed so the id is always "mixed".
 */
export const TOURNAMENT_ID_ALPHABET = '0123456789abcdefghijkmnopqrstuvwxyz';
const TOURNAMENT_ID_DIGITS = '0123456789';
const TOURNAMENT_ID_LETTERS = 'abcdefghijkmnopqrstuvwxyz';
export const TOURNAMENT_ID_PATTERN = /^(?=.*\d)(?=.*[a-km-z])[0-9a-km-z]{6}$/;

export function createTournamentId(random: () => number = Math.random): string {
  const pick = (alphabet: string): string =>
    alphabet[Math.min(alphabet.length - 1, Math.floor(random() * alphabet.length))]!;
  const chars: string[] = [];
  for (let index = 0; index < 6; index += 1) chars.push(pick(TOURNAMENT_ID_ALPHABET));
  if (!chars.some((char) => TOURNAMENT_ID_DIGITS.includes(char))) chars[0] = pick(TOURNAMENT_ID_DIGITS);
  if (!chars.some((char) => TOURNAMENT_ID_LETTERS.includes(char))) chars[1] = pick(TOURNAMENT_ID_LETTERS);
  return chars.join('');
}

/** Match ids are 8-character opaque codes from the ambiguity-free alphabet. */
export const MATCH_ID_PATTERN = /^[0-9a-km-z]{8}$/;

export function createMatchId(
  existing?: ReadonlySet<string>,
  random: () => number = Math.random,
): string {
  const pick = (): string =>
    TOURNAMENT_ID_ALPHABET[
      Math.min(TOURNAMENT_ID_ALPHABET.length - 1, Math.floor(random() * TOURNAMENT_ID_ALPHABET.length))
    ]!;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    let candidate = '';
    for (let index = 0; index < 8; index += 1) candidate += pick();
    if (!existing?.has(candidate)) return candidate;
  }
  throw new Error('failed to generate a unique match id');
}

/** osu!, osu!taiko, osu!catch, osu!mania — mirrors osu! ruleset ids. */
export const RulesetIdSchema = z.number().int().min(0).max(3);
export type RulesetId = z.infer<typeof RulesetIdSchema>;

/** Platform a tournament is played on; it decides the transport for every room. */
export const PlatformSchema = z.enum(['stable', 'lazer']);
export type Platform = z.infer<typeof PlatformSchema>;

/** Multiplayer team mode (`!mp set` team mode / Hub room type). */
export const MatchTypeSchema = z.enum([
  'head_to_head',
  'tag_coop',
  'team_versus',
  'tag_team_versus',
]);
export type MatchType = z.infer<typeof MatchTypeSchema>;

/** Win conditions a stable multiplayer room can be configured with. */
export const RoomWinConditionSchema = z.enum([
  'score',
  'score_v2',
  'accuracy',
  'combo',
]);
export type RoomWinCondition = z.infer<typeof RoomWinConditionSchema>;

export const PLATFORM_TEAM_MODES: Record<Platform, MatchType[]> = {
  stable: ['head_to_head', 'tag_coop', 'team_versus', 'tag_team_versus'],
  lazer: ['head_to_head', 'team_versus'],
};

export const PLATFORM_WIN_CONDITIONS: Record<Platform, RoomWinCondition[]> = {
  stable: ['score', 'score_v2', 'accuracy', 'combo'],
  /** lazer has no room win condition; stages omit the field. */
  lazer: [],
};

export function isTeamModeAllowed(platform: Platform, mode: MatchType): boolean {
  return PLATFORM_TEAM_MODES[platform].includes(mode);
}

export function normalizeRoomMode(platform: Platform, mode: MatchType): MatchType {
  if (isTeamModeAllowed(platform, mode)) return mode;
  return 'team_versus';
}

export const TransportKindSchema = z.enum(['irc', 'referee_hub']);
export type TransportKind = z.infer<typeof TransportKindSchema>;

/**
 * Mod/category code of a slot. osu!'s tournament client uses arbitrary short
 * codes (RC, LN, SV, HB, NM, HD, 4K, ...), so this is not a fixed enum.
 */
export const MappoolCategorySchema = z
  .string()
  .trim()
  .min(1)
  .max(5)
  .regex(
    /^(?=.*[A-Za-z])[A-Za-z0-9]{1,5}$/,
    'category must be 1–5 alphanumeric characters containing a letter',
  )
  .transform((value) => value.toUpperCase());
export type MappoolCategory = z.infer<typeof MappoolCategorySchema>;

const TimestampSchema = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'must be a parseable date-time string',
  });
const UtcTimestampSchema = TimestampSchema.refine((value) => value.endsWith('Z'), {
  message: 'must be a UTC timestamp ending in Z',
});

const IdSchema = z.string().min(1).max(128);

export const TeamIdSchema = z.number().int().nonnegative();
export type TeamId = z.infer<typeof TeamIdSchema>;

/** Ruleset mode of a tournament. `osu` means each beatmap's native mode. */
export const TOURNAMENT_MODES = ['osu', 'taiko', 'catch', 'mania', 'multi'] as const;
export const TournamentModeSchema = z.enum(TOURNAMENT_MODES);
export type TournamentMode = z.infer<typeof TournamentModeSchema>;

/** Explicit map conversion mode; null means retain the beatmap's native mode. */
export const RulesetOverrideSchema = RulesetIdSchema.nullable().default(null);
export type RulesetOverride = z.infer<typeof RulesetOverrideSchema>;

export const TournamentSyncRemoteSchema = z.object({
  provider: z.enum(['mayumi', 'osmaref']),
  id: z.string().min(1).max(200),
  serverUrl: z.string().url().max(500).optional(),
});
export type TournamentSyncRemote = z.infer<typeof TournamentSyncRemoteSchema>;

export const TournamentSyncSchema = z.object({
  status: z.enum(['local', 'tracing', 'sync']),
  remote: TournamentSyncRemoteSchema.optional(),
});
export type TournamentSync = z.infer<typeof TournamentSyncSchema>;

export const TournamentAccessSchema = z.object({
  owner: z.number().int().positive(),
  admins: z.array(z.number().int().positive()).default([]),
  referees: z.array(z.number().int().positive()).default([]),
});
export type TournamentAccess = z.infer<typeof TournamentAccessSchema>;

export const EmbeddedWinByRuleSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(64),
  scoreboard: z.boolean(),
  source: z.string().min(1).max(200_000),
});
export type EmbeddedWinByRule = z.infer<typeof EmbeddedWinByRuleSchema>;

export const TeamMemberSchema = z.object({
  userId: z.number().int().positive(),
  /** Filled from the osu! API after entering the id; never required by hand. */
  username: z.string().max(64).default(''),
});
export type TeamMember = z.infer<typeof TeamMemberSchema>;

/** Team colours are assigned to teamRed/teamBlue per match, not stored here. */
export const TeamSchema = z.object({
  /** Stable zero-based id allocated when the team is created. */
  id: TeamIdSchema,
  name: z.string().min(1).max(64),
  captainUserId: z.number().int().positive().nullable().default(null),
  seed: z.number().int().nonnegative().nullable().default(null),
  members: z.array(TeamMemberSchema).default([]),
});
export type Team = z.infer<typeof TeamSchema>;

export const StageTypeSchema = z.enum(['group', 'knockout']);
export type StageType = z.infer<typeof StageTypeSchema>;

export const StageGroupSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1).max(64),
  teamIds: z.array(TeamIdSchema).default([]),
});
export type StageGroup = z.infer<typeof StageGroupSchema>;

export const MatchScoreSchema = z.object({
  userId: z.number().int().positive().nullable().default(null),
  username: z.string().max(64).default(''),
  score: z.number().int().nonnegative().default(0),
  passed: z.boolean().default(true),
});
export type MatchScore = z.infer<typeof MatchScoreSchema>;

export const MatchDirectionSchema = z.enum(['red', 'blue']);
export type MatchDirection = z.infer<typeof MatchDirectionSchema>;

export const MatchBeatmapResultSchema = z.object({
  slotLabel: z.string().max(16).default(''),
  beatmapId: z.number().int().positive().nullable().default(null),
  winner: MatchDirectionSchema.nullable().default(null),
  scores: z.array(MatchScoreSchema).default([]),
});
export type MatchBeatmapResult = z.infer<typeof MatchBeatmapResultSchema>;

export const LobbyBeatmapResultSchema = z.object({
  slotLabel: z.string().max(16).default(''),
  beatmapId: z.number().int().positive().nullable().default(null),
  scores: z.array(MatchScoreSchema).default([]),
  winner: z.never().optional(),
});
export type LobbyBeatmapResult = z.infer<typeof LobbyBeatmapResultSchema>;

export const MatchFixtureResultSchema = z.object({
  scoreRed: z.number().int().nonnegative().default(0),
  scoreBlue: z.number().int().nonnegative().default(0),
  forfeit: MatchDirectionSchema.nullable().optional(),
  /** Every multiplayer room this match was played in, oldest first. */
  roomIds: z.array(z.number().int().positive()).default([]),
  /** The room mplink lookups read. Always one of roomIds or null. */
  activeRoomId: z.number().int().positive().nullable().default(null),
  beatmaps: z.array(MatchBeatmapResultSchema).default([]),
});
export type MatchFixtureResult = z.infer<typeof MatchFixtureResultSchema>;

export const LobbyFixtureResultSchema = z.object({
  roomIds: z.array(z.number().int().positive()).default([]),
  activeRoomId: z.number().int().positive().nullable().default(null),
  beatmaps: z.array(LobbyBeatmapResultSchema).default([]),
  scoreRed: z.never().optional(),
  scoreBlue: z.never().optional(),
  forfeit: z.never().optional(),
});
export type LobbyFixtureResult = z.infer<typeof LobbyFixtureResultSchema>;

export type MatchResult = MatchFixtureResult | LobbyFixtureResult;

export const TournamentMatchTypeSchema = z.enum(['lobby', 'match']);
export type TournamentMatchType = z.infer<typeof TournamentMatchTypeSchema>;

export const RefereeSchema = z.object({
  userId: z.number().int().positive(),
  username: z.string().max(64).default(''),
});
export type Referee = z.infer<typeof RefereeSchema>;

/** Derives the canonical osu! beatmap URL from a beatmap id. */
export function beatmapUrlFor(beatmapId: number): string {
  return `https://osu.ppy.sh/b/${beatmapId}`;
}

export const MappoolBeatmapMetaSchema = z.object({
  title: z.string().default(''),
  artist: z.string().default(''),
  mapper: z.string().default(''),
  difficultyName: z.string().default(''),
  mode: z.string().optional(),
  beatmapsetId: z.number().int().positive().nullable().default(null),
  coverUrl: z.string().max(500).optional(),
  id: z.never().optional(),
  beatmapUrl: z.never().optional(),
});
export type MappoolBeatmapMeta = z.infer<typeof MappoolBeatmapMetaSchema>;
export type MappoolBeatmapInfo = MappoolBeatmapMeta;

/**
 * A mappool slot. `id` and `label` are not stored; labels are derived from
 * `category` and list order via `computeSlotLabels` / `labelSlots`.
 * Platform-specific fields (`freemod` on stable; `allowedMods`/`freestyle` on
 * lazer) intentionally have NO defaults so forbidden keys are never synthesized.
 */
export const MappoolSlotSchema = z.object({
  id: z.never().optional(),
  label: z.never().optional(),
  category: MappoolCategorySchema,
  beatmapId: z.number().int().positive(),
  /** null selects the beatmap's native ruleset; otherwise this may request conversion. */
  rulesetId: RulesetOverrideSchema,
  requiredMods: z.array(z.string().min(1).max(16)).default([]),
  /** Snapshot of the beatmap metadata resolved when the id was edited. */
  beatmap: MappoolBeatmapMetaSchema.nullable().optional().default(null),
  /** Stable-only: `!mp mods Freemod`; Bancho filters out conflicting mods. */
  freemod: z.boolean().optional(),
  /** Lazer-only: optional mods players may pick. */
  allowedMods: z.array(z.string().min(1).max(16)).optional(),
  /** Lazer-only: players may pick any mod and adjust difficulty. */
  freestyle: z.boolean().optional(),
});
export type MappoolSlot = z.infer<typeof MappoolSlotSchema>;

export type LabeledMappoolSlot = Omit<MappoolSlot, 'label'> & { label: string };

export const FlowActionSchema = z.enum(['protect', 'ban', 'pick']);
export type FlowAction = z.infer<typeof FlowActionSchema>;

export const FlowPhaseOrderSchema = z.enum(['abab', 'aabb', 'abba']);
export type FlowPhaseOrder = z.infer<typeof FlowPhaseOrderSchema>;

/**
 * A flow phase. `countPerTeam` is the number of actions each team gets.
 * One pick per team is a best-of-three; the tiebreaker is an extra map.
 */
export const FlowPhaseSchema = z.object({
  action: FlowActionSchema,
  countPerTeam: z.number().int().min(1).max(15),
  order: FlowPhaseOrderSchema.default('abab'),
});
export type FlowPhase = z.infer<typeof FlowPhaseSchema>;

export const FlowTriggerSchema = z.object({
  /** Team whose score is watched. */
  subject: MatchDirectionSchema,
  threshold: z.number().int().min(1).max(31),
  /** Repeat the grant every N additional points after the threshold; 0 disables repeats. */
  repeatEvery: z.number().int().min(0).max(31).default(0),
  /** Which team receives the extra action. */
  grantTo: z.enum(['subject', 'opponent']).default('opponent'),
  action: FlowActionSchema,
  count: z.number().int().min(1).max(10).default(1),
});
export type FlowTrigger = z.infer<typeof FlowTriggerSchema>;

export const MatchFlowSchema = z.object({
  phases: z.array(FlowPhaseSchema).min(1),
  triggers: z.array(FlowTriggerSchema).default([]),
});
export type MatchFlow = z.infer<typeof MatchFlowSchema>;

/** External origin anchor of an imported match; Mayumi write-back needs the raw ids. */
export const MatchExternalSchema = z.object({
  provider: z.literal('mayumi'),
  /** Mayumi's original `stage_name`, before the local 64-character clamp. */
  stageName: z.string().min(1).max(200),
  /** Mayumi's schedule `match_id` (a UUID), not the draw `M1`/`W1` id. */
  matchId: z.string().min(1).max(128),
  /** Qualifier lobby name such as `Q3`; null for bracket matches. */
  lobbyName: z.string().max(64).nullable().default(null),
  /** Raw MP links from Mayumi, kept so a later sync can merge them. */
  matchUrls: z.array(z.string().min(1).max(500)).max(20).default([]),
});
export type MatchExternal = z.infer<typeof MatchExternalSchema>;

const MatchBaseSchema = z.object({
  id: z.string().regex(MATCH_ID_PATTERN, 'match id must be 8 lowercase alphanumeric chars (excluding l)'),
  /** Optional group membership for group-stage fixtures; null on knockout stages. */
  groupId: z.number().int().nonnegative().nullable().default(null),
  refereeIds: z.array(z.number().int().positive()).default([]),
  /** Required UTC timestamp ending in Z. */
  scheduledAt: UtcTimestampSchema,
  /** Set for imported matches; absent for matches created locally. */
  external: MatchExternalSchema.optional(),
});

export const LobbyFixtureSchema = MatchBaseSchema.extend({
  type: z.literal('lobby'),
  teamIds: z.array(TeamIdSchema).min(1),
  roomMode: MatchTypeSchema.default('head_to_head'),
  result: LobbyFixtureResultSchema.default({ roomIds: [], activeRoomId: null, beatmaps: [] }),
});
export type LobbyFixture = z.infer<typeof LobbyFixtureSchema>;

export const MatchFixtureSchema = MatchBaseSchema.extend({
  type: z.literal('match'),
  teamRedId: TeamIdSchema,
  teamBlueId: TeamIdSchema,
  roomMode: MatchTypeSchema.default('team_versus'),
  result: MatchFixtureResultSchema.default({
    scoreRed: 0,
    scoreBlue: 0,
    roomIds: [],
    activeRoomId: null,
    beatmaps: [],
  }),
});
export type MatchFixture = z.infer<typeof MatchFixtureSchema>;

export const MatchSchema = z.discriminatedUnion('type', [LobbyFixtureSchema, MatchFixtureSchema]);
export type Match = z.infer<typeof MatchSchema>;

const StageBaseSchema = z.object({
  name: z.string().min(1).max(64),
  /** Room win condition applied on stable only; omitted on lazer. */
  winCondition: RoomWinConditionSchema.optional(),
  /** Win-by rule used to decide each beatmap. */
  winByRuleId: z.string().min(1).max(128).default(BUILTIN_WIN_BY_RULE_ID),
  slots: z.array(MappoolSlotSchema).default([]),
  flow: MatchFlowSchema.nullable(),
  matches: z.array(MatchSchema).default([]),
});

export const GroupStageSchema = StageBaseSchema.extend({
  type: z.literal('group'),
  groups: z.array(StageGroupSchema).default([]),
});
export type GroupStage = z.infer<typeof GroupStageSchema>;

export const KnockoutStageSchema = StageBaseSchema.extend({
  type: z.literal('knockout'),
  groups: z.never().optional(),
});
export type KnockoutStage = z.infer<typeof KnockoutStageSchema>;

export const StageSchema = z.discriminatedUnion('type', [GroupStageSchema, KnockoutStageSchema]);
export type Stage = z.infer<typeof StageSchema>;

/** Derives the stage best-of from all `pick` phases in its flow. */
export function deriveBestOf(flow: MatchFlow | null): number {
  if (!flow) return 1;
  const picks = flow.phases
    .filter((phase) => phase.action === 'pick')
    .reduce((sum, phase) => sum + phase.countPerTeam, 0);
  return picks > 0 ? picks * 2 + 1 : 1;
}

/** Returns the effective room win condition for a stage on the given platform. */
export function stageWinCondition(
  platform: Platform,
  stage: Pick<Stage, 'winCondition'>,
): RoomWinCondition {
  return platform === 'lazer' ? 'score' : (stage.winCondition ?? 'score_v2');
}

export const AUTOMATION_TRIGGERS = [
  'match_created',
  'beatmap_started',
  'beatmap_completed',
  'match_finished',
  'action_applied',
] as const;
export const AutomationTriggerSchema = z.enum(AUTOMATION_TRIGGERS);
export type AutomationTrigger = z.infer<typeof AutomationTriggerSchema>;

/** One automatic chat message; empty strings are kept in the editor but not sent. */
export const AutomationMessageSchema = z.string().max(500);

export const AutomationActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('chat'),
    template: AutomationMessageSchema,
  }),
  z.object({
    type: z.literal('result'),
  }),
]);
export type AutomationAction = z.infer<typeof AutomationActionSchema>;

export const AutomationMessagesSchema = z.object({
  match_created: z.array(AutomationActionSchema).default([]),
  beatmap_started: z.array(AutomationActionSchema).default([]),
  beatmap_completed: z.array(AutomationActionSchema).default([]),
  match_finished: z.array(AutomationActionSchema).default([]),
  action_applied: z.array(AutomationActionSchema).default([]),
});
export type AutomationMessages = z.infer<typeof AutomationMessagesSchema>;

/** Portable document shape: empty trigger lists may be omitted. */
export const DocumentAutomationMessagesSchema = z.object({
  match_created: z.array(AutomationActionSchema).optional(),
  beatmap_started: z.array(AutomationActionSchema).optional(),
  beatmap_completed: z.array(AutomationActionSchema).optional(),
  match_finished: z.array(AutomationActionSchema).optional(),
  action_applied: z.array(AutomationActionSchema).optional(),
});
export type DocumentAutomationMessages = z.infer<typeof DocumentAutomationMessagesSchema>;

export function emptyAutomationMessages(): AutomationMessages {
  return {
    match_created: [],
    beatmap_started: [],
    beatmap_completed: [],
    match_finished: [],
    action_applied: [],
  };
}

/** One webhook target. Export and import preserve `url` verbatim. */
export const WebhookSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('discord'),
    name: z.string().min(1).max(100),
    url: z
      .string()
      .trim()
      .url()
      .max(500)
      .refine((value) => value.startsWith('https://'), {
        message: 'discord webhook urls must use https',
      }),
    triggers: z.array(AutomationTriggerSchema).default([]),
  }),
]);
export type Webhook = z.infer<typeof WebhookSchema>;

export const ABBREVIATION_MAX_LENGTH = 10;

/** Uppercases and truncates an abbreviation to the stored limit. */
export function normalizeAbbreviation(value: string): string {
  return value.trim().toUpperCase().slice(0, ABBREVIATION_MAX_LENGTH);
}

const AbbreviationSchema = z
  .string()
  .trim()
  .min(1)
  .max(ABBREVIATION_MAX_LENGTH)
  .transform((value) => value.toUpperCase())
  .refine((value) => value.length <= ABBREVIATION_MAX_LENGTH, {
    message: `abbreviation must be at most ${ABBREVIATION_MAX_LENGTH} characters`,
  });

/**
 * Portable v10 tournament document (import/export and Sync carrier).
 * Contains no machine-local id, revision, timestamps, or `osmaref-cover:` paths.
 */
export const TournamentDocumentSchema = z
  .object({
    title: z.literal(TOURNAMENT_DOCUMENT_TITLE),
    version: z.literal(TOURNAMENT_SCHEMA_VERSION),
    name: z.string().min(1).max(120),
    abbreviation: AbbreviationSchema,
    platform: PlatformSchema,
    mode: TournamentModeSchema,
    teamSize: z.number().int().min(1).max(16).default(4),
    sync: TournamentSyncSchema,
    access: TournamentAccessSchema.optional(),
    teams: z.array(TeamSchema),
    stages: z.array(StageSchema),
    automation: DocumentAutomationMessagesSchema.optional(),
    webhooks: z.array(WebhookSchema).default([]),
    winByRules: z.array(EmbeddedWinByRuleSchema).default([]),
  })
  .superRefine((doc, ctx) => {
    for (const issue of validateTournamentReferences(doc, { forDocument: true })) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: issue.message,
        path: issue.path,
      });
    }
  });
export type TournamentDocument = z.infer<typeof TournamentDocumentSchema>;

/**
 * Local tournament model stored in SQLite and passed across IPC and sessions.
 */
export const TournamentSchema = z
  .object({
    version: z.literal(TOURNAMENT_SCHEMA_VERSION),
    id: IdSchema,
    name: z.string().min(1).max(120),
    abbreviation: AbbreviationSchema,
    platform: PlatformSchema.default('stable'),
    mode: TournamentModeSchema.default('osu'),
    /** Expected players per team in an actual match; roster length is independent. */
    teamSize: z.number().int().min(1).max(16).default(4),
    sync: TournamentSyncSchema.default({ status: 'local' }),
    access: TournamentAccessSchema.optional(),
    teams: z.array(TeamSchema).default([]),
    stages: z.array(StageSchema).default([]),
    automation: AutomationMessagesSchema.default(emptyAutomationMessages),
    webhooks: z.array(WebhookSchema).default([]),
    revision: z.number().int().min(1).default(1),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .superRefine((tournament, ctx) => {
    for (const issue of validateTournamentReferences(tournament, { forDocument: false })) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: issue.message,
        path: issue.path,
      });
    }
  });
export type Tournament = z.infer<typeof TournamentSchema>;

export interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

export interface ValidateTournamentOptions {
  forDocument?: boolean;
}

type ValidatableTournament = Pick<Tournament, 'platform' | 'teams' | 'stages' | 'sync'> & {
  access?: TournamentAccess;
  winByRules?: EmbeddedWinByRule[];
};

/**
 * Cross-field validation covering all rules in tournament-format-v10.md §11.
 * Kept exported so the UI can show a checklist instead of only failing on save.
 */
export function validateTournamentReferences(
  tournament: ValidatableTournament,
  options: ValidateTournamentOptions = {},
): ValidationIssue[] {
  const forDocument = options.forDocument ?? false;
  const issues: ValidationIssue[] = [];

  // 13. sync invariants
  if (tournament.sync.status === 'tracing') {
    if (!tournament.sync.remote || tournament.sync.remote.provider !== 'mayumi') {
      issues.push({
        path: ['sync', 'remote'],
        message: 'tracing sync status requires a mayumi remote binding',
      });
    }
  } else if (tournament.sync.status === 'sync') {
    if (!tournament.sync.remote || tournament.sync.remote.provider !== 'osmaref') {
      issues.push({
        path: ['sync', 'remote'],
        message: 'sync status requires an osmaref remote binding',
      });
    }
  }

  // Optional access deduplication
  if (tournament.access) {
    const adminIds = new Set<number>();
    tournament.access.admins.forEach((userId, index) => {
      if (adminIds.has(userId)) {
        issues.push({
          path: ['access', 'admins', index],
          message: `duplicate admin userId ${userId}`,
        });
      }
      adminIds.add(userId);
    });
    const refIds = new Set<number>();
    tournament.access.referees.forEach((userId, index) => {
      if (refIds.has(userId)) {
        issues.push({
          path: ['access', 'referees', index],
          message: `duplicate referee userId ${userId}`,
        });
      }
      refIds.add(userId);
    });
  }

  // 14. winByRules uniqueness & built-in collision check
  const embeddedRuleIds = new Set<string>();
  (tournament.winByRules ?? []).forEach((rule, index) => {
    if (rule.id === BUILTIN_WIN_BY_RULE_ID) {
      issues.push({
        path: ['winByRules', index, 'id'],
        message: `winByRule id "${rule.id}" conflicts with the built-in rule`,
      });
    } else if (embeddedRuleIds.has(rule.id)) {
      issues.push({
        path: ['winByRules', index, 'id'],
        message: `duplicate winByRule id "${rule.id}"`,
      });
    }
    embeddedRuleIds.add(rule.id);
  });

  // 1. Teams uniqueness & captain membership
  const teamIds = new Set<TeamId>();
  tournament.teams.forEach((team, index) => {
    if (teamIds.has(team.id)) {
      issues.push({ path: ['teams', index, 'id'], message: `duplicate team id "${team.id}"` });
    }
    teamIds.add(team.id);
    const memberIds = new Set<number>();
    team.members.forEach((member, memberIndex) => {
      if (memberIds.has(member.userId)) {
        issues.push({
          path: ['teams', index, 'members', memberIndex, 'userId'],
          message: `user ${member.userId} appears twice in team "${team.name}"`,
        });
      }
      memberIds.add(member.userId);
    });
    if (team.captainUserId !== null && !memberIds.has(team.captainUserId)) {
      issues.push({
        path: ['teams', index, 'captainUserId'],
        message: `captain ${team.captainUserId} is not a member of team "${team.name}"`,
      });
    }
  });

  const matchIds = new Set<string>();
  tournament.stages.forEach((stage, stageIndex) => {
    const stagePath = ['stages', stageIndex] as (string | number)[];

    // 5. winCondition only allowed on stable
    if (stage.winCondition !== undefined && tournament.platform !== 'stable') {
      issues.push({
        path: [...stagePath, 'winCondition'],
        message: 'winCondition is only allowed on the stable platform',
      });
    }

    // 14. Referenced non-builtin winByRuleId must be present in winByRules (documents)
    if (
      forDocument &&
      stage.winByRuleId !== BUILTIN_WIN_BY_RULE_ID &&
      !embeddedRuleIds.has(stage.winByRuleId)
    ) {
      issues.push({
        path: [...stagePath, 'winByRuleId'],
        message: `missing embedded winByRule "${stage.winByRuleId}"`,
      });
    }

    // 2 & 3. Stage groups
    const groupIds = new Set<number>();
    const groupMap = new Map<number, StageGroup>();
    if (stage.type === 'knockout') {
      if ('groups' in stage && (stage as { groups?: unknown }).groups !== undefined) {
        issues.push({
          path: [...stagePath, 'groups'],
          message: 'knockout stages cannot define groups',
        });
      }
    } else {
      const assignedTeams = new Set<TeamId>();
      stage.groups.forEach((group, groupIndex) => {
        const groupPath = [...stagePath, 'groups', groupIndex];
        if (groupIds.has(group.id)) {
          issues.push({ path: [...groupPath, 'id'], message: `duplicate group id ${group.id}` });
        }
        groupIds.add(group.id);
        groupMap.set(group.id, group);
        const localTeamIds = new Set<TeamId>();
        group.teamIds.forEach((teamId, teamIndex) => {
          if (!teamIds.has(teamId)) {
            issues.push({
              path: [...groupPath, 'teamIds', teamIndex],
              message: `group "${group.name}" references unknown team ${teamId}`,
            });
          }
          if (localTeamIds.has(teamId)) {
            issues.push({
              path: [...groupPath, 'teamIds', teamIndex],
              message: `team ${teamId} appears twice in group "${group.name}"`,
            });
          }
          if (assignedTeams.has(teamId)) {
            issues.push({
              path: [...groupPath, 'teamIds', teamIndex],
              message: `team ${teamId} is assigned to multiple groups in stage "${stage.name}"`,
            });
          }
          localTeamIds.add(teamId);
          assignedTeams.add(teamId);
        });
      });
    }

    // 4. Slots
    const beatmaps = new Set<number>();
    stage.slots.forEach((slot, slotIndex) => {
      const slotPath = [...stagePath, 'slots', slotIndex];
      const category = slot.category.trim();
      if (!category || !/^(?=.*[A-Za-z])[A-Za-z0-9]{1,5}$/.test(category)) {
        issues.push({
          path: [...slotPath, 'category'],
          message: 'slot category must be 1–5 alphanumeric characters containing a letter',
        });
      }
      if (Number.isInteger(slot.beatmapId) && slot.beatmapId > 0) {
        if (beatmaps.has(slot.beatmapId)) {
          issues.push({
            path: [...slotPath, 'beatmapId'],
            message: `beatmap ${slot.beatmapId} appears twice in stage "${stage.name}"`,
          });
        }
        beatmaps.add(slot.beatmapId);
      } else {
        issues.push({
          path: [...slotPath, 'beatmapId'],
          message: 'beatmap id must be a positive number',
        });
      }
      if (tournament.platform === 'stable') {
        if (slot.allowedMods !== undefined) {
          issues.push({
            path: [...slotPath, 'allowedMods'],
            message: 'allowedMods is not allowed on the stable platform',
          });
        }
        if (slot.freestyle !== undefined) {
          issues.push({
            path: [...slotPath, 'freestyle'],
            message: 'freestyle is not allowed on the stable platform',
          });
        }
      } else {
        if (slot.freemod !== undefined) {
          issues.push({
            path: [...slotPath, 'freemod'],
            message: 'freemod is not allowed on the lazer platform',
          });
        }
        if (slot.freestyle === true && (slot.allowedMods?.length ?? 0) > 0) {
          issues.push({
            path: [...slotPath, 'allowedMods'],
            message: 'freestyle slots cannot also declare allowed mods',
          });
        }
      }
      if (forDocument && slot.beatmap?.coverUrl?.startsWith('osmaref-cover:')) {
        issues.push({
          path: [...slotPath, 'beatmap', 'coverUrl'],
          message: 'local osmaref-cover paths are not allowed in exported documents',
        });
      }
    });

    // 6 & 7. Flow
    if (stage.flow === null) {
      if (stage.matches.some((match) => match.type === 'match')) {
        issues.push({
          path: [...stagePath, 'flow'],
          message: 'flow can only be null for pure lobby stages',
        });
      }
    } else {
      if (stage.flow.phases.length === 0) {
        issues.push({
          path: [...stagePath, 'flow', 'phases'],
          message: 'a match flow needs at least one phase',
        });
      }
      const totalPicks = stage.flow.phases
        .filter((phase) => phase.action === 'pick')
        .reduce((sum, phase) => sum + phase.countPerTeam, 0);
      if (totalPicks < 1) {
        issues.push({
          path: [...stagePath, 'flow', 'phases'],
          message: 'a match flow needs a pick phase',
        });
      } else if (totalPicks > 15) {
        issues.push({
          path: [...stagePath, 'flow', 'phases'],
          message: 'total pick count per team cannot exceed 15',
        });
      }
      const derivedBestOf = deriveBestOf(stage.flow);
      stage.flow.triggers.forEach((trigger, triggerIndex) => {
        if (trigger.threshold > derivedBestOf) {
          issues.push({
            path: [...stagePath, 'flow', 'triggers', triggerIndex, 'threshold'],
            message: 'trigger threshold cannot exceed the derived best-of',
          });
        }
      });
    }

    // 8, 9, 10, 11. Matches
    stage.matches.forEach((match, matchIndex) => {
      const matchPath = [...stagePath, 'matches', matchIndex];
      if (!MATCH_ID_PATTERN.test(match.id)) {
        issues.push({
          path: [...matchPath, 'id'],
          message: `invalid match id "${match.id}"`,
        });
      }
      if (matchIds.has(match.id)) {
        issues.push({ path: [...matchPath, 'id'], message: `duplicate match id "${match.id}"` });
      }
      matchIds.add(match.id);
      if (!isTeamModeAllowed(tournament.platform, match.roomMode)) {
        issues.push({
          path: [...matchPath, 'roomMode'],
          message: `team mode "${match.roomMode}" is not available on the ${tournament.platform} platform`,
        });
      }
      const refIds = new Set<number>();
      match.refereeIds.forEach((userId, refIndex) => {
        if (refIds.has(userId)) {
          issues.push({
            path: [...matchPath, 'refereeIds', refIndex],
            message: `duplicate referee userId ${userId} in match #${matchIndex + 1}`,
          });
        }
        refIds.add(userId);
      });
      if (match.groupId !== null) {
        if (stage.type === 'knockout') {
          issues.push({
            path: [...matchPath, 'groupId'],
            message: `knockout stage match #${matchIndex + 1} must have groupId null`,
          });
        } else if (!groupIds.has(match.groupId)) {
          issues.push({
            path: [...matchPath, 'groupId'],
            message: `unknown group ${match.groupId} in stage "${stage.name}"`,
          });
        }
      }
      const participants =
        match.type === 'match' ? [match.teamRedId, match.teamBlueId] : match.teamIds;
      if (match.type === 'lobby' && participants.length < 1) {
        issues.push({
          path: [...matchPath, 'teamIds'],
          message: `lobby #${matchIndex + 1} requires at least one team`,
        });
      }
      const participantIds = new Set<TeamId>();
      participants.forEach((teamId, teamIndex) => {
        if (!teamIds.has(teamId)) {
          issues.push({
            path:
              match.type === 'match'
                ? [...matchPath, teamIndex === 0 ? 'teamRedId' : 'teamBlueId']
                : [...matchPath, 'teamIds', teamIndex],
            message: `match #${matchIndex + 1} references unknown team ${teamId}`,
          });
        }
        if (participantIds.has(teamId)) {
          issues.push({
            path: match.type === 'match' ? matchPath : [...matchPath, 'teamIds', teamIndex],
            message: `team ${teamId} appears more than once in match #${matchIndex + 1}`,
          });
        }
        participantIds.add(teamId);
      });
      if (stage.type === 'group' && match.groupId !== null) {
        const group = groupMap.get(match.groupId);
        if (group && participants.some((teamId) => !group.teamIds.includes(teamId))) {
          issues.push({
            path: [...matchPath, 'groupId'],
            message: `match #${matchIndex + 1} includes a team outside group "${group.name}"`,
          });
        }
      }
      // 11. activeRoomId ∈ roomIds
      if (
        match.result.activeRoomId !== null &&
        !match.result.roomIds.includes(match.result.activeRoomId)
      ) {
        issues.push({
          path: [...matchPath, 'result', 'activeRoomId'],
          message: 'activeRoomId must exist in roomIds',
        });
      }
    });
  });

  return issues;
}

export function normalizeSlotLabel(label: string): string {
  return label.trim().toUpperCase();
}

/** Trailing digits of a slot label, i.e. the sequence in `HB2`; `TB` yields an empty string. */
export function slotLabelSequence(label: string): string {
  return label.match(/(\d+)$/)?.[1] ?? '';
}

/** Build a slot label from its category and sequence number. */
export function composeSlotLabel(category: string, sequence: string): string {
  return `${category}${sequence}`;
}

/**
 * Derives every slot label from its category in list order: `1..n` per
 * category, except a category that holds a single beatmap, which drops the
 * number so `TB` stays `TB` instead of becoming `TB1`.
 */
export function computeSlotLabels(slots: readonly Pick<MappoolSlot, 'category'>[]): string[] {
  const totals = new Map<string, number>();
  for (const slot of slots) {
    const category = slot.category.trim().toUpperCase();
    totals.set(category, (totals.get(category) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return slots.map((slot) => {
    const category = slot.category.trim().toUpperCase();
    const index = (seen.get(category) ?? 0) + 1;
    seen.set(category, index);
    if (!category) return '';
    return totals.get(category) === 1 ? category : `${category}${index}`;
  });
}

export function labelSlots(slots: readonly MappoolSlot[]): LabeledMappoolSlot[] {
  const labels = computeSlotLabels(slots);
  return slots.map((slot, index) => ({ ...slot, label: labels[index]! }));
}

export const KNOWN_MODS = [
  'NM',
  'HD',
  'HR',
  'EZ',
  'DT',
  'NC',
  'HT',
  'FL',
  'SO',
  'FI',
  'SD',
  'PF',
  'NF',
  'AT',
  'MR',
  'CL',
  'DA',
  'RX',
  'AP',
  'V2',
  'FREEMOD',
  'NONE',
] as const;

/** Parses a portable v10 tournament document. Older documents are rejected. */
export function parseTournamentDocument(input: unknown) {
  return TournamentDocumentSchema.safeParse(input);
}

/** Parses a local v10 tournament record. Older records are rejected. */
export function parseTournament(input: unknown) {
  return TournamentSchema.safeParse(input);
}

function cleanSlotForDocument(slot: MappoolSlot, platform: Platform): MappoolSlot {
  const beatmap: MappoolBeatmapMeta | null = slot.beatmap
    ? {
        title: slot.beatmap.title,
        artist: slot.beatmap.artist,
        mapper: slot.beatmap.mapper,
        difficultyName: slot.beatmap.difficultyName,
        ...(slot.beatmap.mode ? { mode: slot.beatmap.mode } : {}),
        beatmapsetId: slot.beatmap.beatmapsetId,
        ...(slot.beatmap.coverUrl && !slot.beatmap.coverUrl.startsWith('osmaref-cover:')
          ? { coverUrl: slot.beatmap.coverUrl }
          : {}),
      }
    : null;
  const base: MappoolSlot = {
    category: slot.category.trim().toUpperCase(),
    beatmapId: slot.beatmapId,
    rulesetId: slot.rulesetId,
    requiredMods: [...slot.requiredMods],
    beatmap,
  };
  if (platform === 'stable') {
    if (slot.freemod) base.freemod = true;
    return base;
  }
  if (slot.allowedMods && slot.allowedMods.length > 0) base.allowedMods = [...slot.allowedMods];
  if (slot.freestyle) base.freestyle = true;
  return base;
}

function cleanAutomationForDocument(
  automation: AutomationMessages,
): Partial<Record<AutomationTrigger, AutomationAction[]>> | undefined {
  const out: Partial<Record<AutomationTrigger, AutomationAction[]>> = {};
  let hasAny = false;
  for (const trigger of AUTOMATION_TRIGGERS) {
    const actions = automation[trigger];
    if (actions && actions.length > 0) {
      out[trigger] = actions.map((action) =>
        action.type === 'chat' ? { type: 'chat', template: action.template } : { type: 'result' },
      );
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/** Converts a local Tournament into a clean, validated portable v10 document. */
export function toTournamentDocument(
  tournament: Tournament,
  winByRules: readonly EmbeddedWinByRule[] = [],
): TournamentDocument {
  const stages: Stage[] = tournament.stages.map((stage) => {
    const slots = stage.slots.map((slot) => cleanSlotForDocument(slot, tournament.platform));
    const matches: Match[] = stage.matches.map((match) => {
      const common = {
        id: match.id,
        groupId: stage.type === 'knockout' ? null : match.groupId,
        refereeIds: [...match.refereeIds],
        scheduledAt: match.scheduledAt,
        ...(match.external ? { external: structuredClone(match.external) } : {}),
      };
      if (match.type === 'lobby') {
        return {
          ...common,
          type: 'lobby' as const,
          teamIds: [...match.teamIds],
          roomMode: match.roomMode,
          result: {
            roomIds: [...match.result.roomIds],
            activeRoomId: match.result.activeRoomId,
            beatmaps: match.result.beatmaps.map((bm) => ({
              slotLabel: bm.slotLabel,
              beatmapId: bm.beatmapId,
              scores: bm.scores.map((score) => ({ ...score })),
            })),
          },
        };
      }
      return {
        ...common,
        type: 'match' as const,
        teamRedId: match.teamRedId,
        teamBlueId: match.teamBlueId,
        roomMode: match.roomMode,
        result: {
          scoreRed: match.result.scoreRed,
          scoreBlue: match.result.scoreBlue,
          ...(match.result.forfeit !== undefined ? { forfeit: match.result.forfeit } : {}),
          roomIds: [...match.result.roomIds],
          activeRoomId: match.result.activeRoomId,
          beatmaps: match.result.beatmaps.map((bm) => ({
            slotLabel: bm.slotLabel,
            beatmapId: bm.beatmapId,
            winner: bm.winner,
            scores: bm.scores.map((score) => ({ ...score })),
          })),
        },
      };
    });
    const base = {
      name: stage.name,
      ...(tournament.platform === 'stable' && stage.winCondition !== undefined
        ? { winCondition: stage.winCondition }
        : {}),
      winByRuleId: stage.winByRuleId,
      slots,
      flow: stage.flow ? structuredClone(stage.flow) : null,
      matches,
    };
    if (stage.type === 'group') {
      return {
        ...base,
        type: 'group' as const,
        groups: stage.groups.map((group) => ({
          id: group.id,
          name: group.name,
          teamIds: [...group.teamIds],
        })),
      };
    }
    return {
      ...base,
      type: 'knockout' as const,
    };
  });

  const automation = cleanAutomationForDocument(tournament.automation);
  const rawDoc = {
    title: TOURNAMENT_DOCUMENT_TITLE,
    version: TOURNAMENT_SCHEMA_VERSION,
    name: tournament.name,
    abbreviation: tournament.abbreviation,
    platform: tournament.platform,
    mode: tournament.mode,
    teamSize: tournament.teamSize,
    sync: structuredClone(tournament.sync),
    ...(tournament.access ? { access: structuredClone(tournament.access) } : {}),
    teams: structuredClone(tournament.teams),
    stages,
    ...(automation ? { automation } : {}),
    webhooks: structuredClone(tournament.webhooks),
    winByRules: structuredClone([...winByRules]),
  };
  return TournamentDocumentSchema.parse(rawDoc);
}

/** Converts a validated portable v10 document into a local Tournament record. */
export function fromTournamentDocument(
  doc: TournamentDocument,
  options?: { id?: string; now?: Date },
): Tournament {
  const timestamp = (options?.now ?? new Date()).toISOString();
  const normalizedAutomation = emptyAutomationMessages();
  for (const trigger of AUTOMATION_TRIGGERS) {
    normalizedAutomation[trigger] = structuredClone(doc.automation?.[trigger] ?? []);
  }
  return TournamentSchema.parse({
    version: TOURNAMENT_SCHEMA_VERSION,
    id: options?.id ?? createTournamentId(),
    name: doc.name,
    abbreviation: doc.abbreviation,
    platform: doc.platform,
    mode: doc.mode,
    teamSize: doc.teamSize,
    sync: structuredClone(doc.sync),
    ...(doc.access ? { access: structuredClone(doc.access) } : {}),
    teams: structuredClone(doc.teams),
    stages: structuredClone(doc.stages),
    automation: normalizedAutomation,
    webhooks: structuredClone(doc.webhooks),
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export function createEmptyTournament(name: string, now = new Date()): Tournament {
  const timestamp = now.toISOString();
  return {
    version: TOURNAMENT_SCHEMA_VERSION,
    id: createTournamentId(),
    name,
    abbreviation: normalizeAbbreviation(name) || 'TOURNAMENT',
    platform: 'stable',
    mode: 'osu',
    teamSize: 4,
    sync: { status: 'local' },
    teams: [
      { id: 0, name: 'Team 1', captainUserId: null, seed: null, members: [] },
      { id: 1, name: 'Team 2', captainUserId: null, seed: null, members: [] },
    ],
    stages: [
      {
        name: 'Stage 1',
        type: 'knockout',
        winCondition: 'score_v2',
        winByRuleId: BUILTIN_WIN_BY_RULE_ID,
        slots: [],
        flow: {
          phases: [
            {
              action: 'ban',
              countPerTeam: 1,
              order: 'abab',
            },
            {
              action: 'pick',
              countPerTeam: 4,
              order: 'abab',
            },
          ],
          triggers: [],
        },
        matches: [],
      },
    ],
    automation: emptyAutomationMessages(),
    webhooks: [],
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function findMatch(tournament: Tournament, matchId: string): Match | undefined {
  return tournament.stages.flatMap((stage) => stage.matches).find((match) => match.id === matchId);
}

export function findStageForMatch(tournament: Tournament, matchId: string): Stage | undefined {
  return tournament.stages.find((stage) => stage.matches.some((match) => match.id === matchId));
}

export function matchTeamIds(match: Match): TeamId[] {
  return match.type === 'match' ? [match.teamRedId, match.teamBlueId] : match.teamIds;
}

/** Human label for a match row: no stored title, only participants. */
export function matchSessionName(
  tournament: Tournament,
  stage: Stage,
  match: Match,
): string {
  if (match.type === 'lobby') return `${stage.name} Lobby`;
  const red = findTeam(tournament, match.teamRedId)?.name ?? `Team ${match.teamRedId}`;
  const blue = findTeam(tournament, match.teamBlueId)?.name ?? `Team ${match.teamBlueId}`;
  return `${red} vs ${blue}`;
}

/** Room name generated from the tournament, stage and participants. */
export function buildRoomName(
  tournament: Tournament,
  stage: Stage,
  match: Match,
): string {
  if (match.type === 'lobby') {
    const index = stage.matches.indexOf(match) + 1;
    return `${tournament.abbreviation}: (Lobby) vs (#${Math.max(1, index)})`.slice(0, 160);
  }
  const red = findTeam(tournament, match.teamRedId)?.name ?? `Team ${match.teamRedId}`;
  const blue = findTeam(tournament, match.teamBlueId)?.name ?? `Team ${match.teamBlueId}`;
  return `${tournament.abbreviation}: (${red}) vs (${blue})`.slice(0, 160);
}

export function findTeam(tournament: Tournament, teamId: TeamId | string): Team | undefined {
  const id = typeof teamId === 'string' ? Number(teamId) : teamId;
  if (!Number.isInteger(id)) return undefined;
  return tournament.teams.find((team) => team.id === id);
}

export function findSlotByLabel(
  stage: { slots: readonly MappoolSlot[] },
  label: string,
): LabeledMappoolSlot | undefined {
  const normalized = normalizeSlotLabel(label);
  return labelSlots(stage.slots).find((slot) => normalizeSlotLabel(slot.label) === normalized);
}
