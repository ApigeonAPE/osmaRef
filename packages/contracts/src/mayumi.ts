import { z } from 'zod';
import { BUILTIN_WIN_BY_RULE_ID } from './winby';
import {
  TournamentSchema,
  createEmptyTournament,
  createMatchId,
  normalizeAbbreviation,
  type LobbyFixture,
  type LobbyFixtureResult,
  type Match,
  type MatchDirection,
  type MatchFixture,
  type MatchFixtureResult,
  type MatchFlow,
  type MappoolBeatmapMeta,
  type MappoolSlot,
  type Platform,
  type RulesetId,
  type Stage,
  type Team,
  type Tournament,
  type TournamentMode,
} from './tournament';

/**
 * Import for Mayumi tournaments.
 *
 * Mayumi is a tournament management site: the public API serves the roster,
 * the schedule, the published mappools and the public draw without a session.
 * `convertMayumiToTournament` is a pure function over a snapshot of those
 * responses, so it can be tested without network access.
 *
 * Only what osmaRef can express is mapped: teams, knockout stages with a pool
 * and a pick/ban flow, and matches with their teams, scores and time. Bracket
 * structure, seeding, warmups and statistics are dropped.
 */

const UidSchema = z.number().int();

const SimpleInfoSchema = z
  .object({
    id: z.string().nullish(),
    uid: z.array(UidSchema).nullish(),
    name: z.string().nullish(),
    avatar_url: z.string().nullish(),
  })
  .passthrough();

export const MayumiPlayerSchema = z
  .object({
    uid: UidSchema,
    name: z.string(),
    /** False for staff who are stored in the same list. */
    player: z.boolean().nullish(),
  })
  .passthrough();
export type MayumiPlayer = z.infer<typeof MayumiPlayerSchema>;

export const MayumiGroupSchema = z
  .object({
    name: z.string(),
    members: z.array(UidSchema).nullish(),
    captains: z.array(UidSchema).nullish(),
  })
  .passthrough();
export type MayumiGroup = z.infer<typeof MayumiGroupSchema>;

export const MayumiTournamentInfoSchema = z
  .object({
    name: z.string(),
    abbreviation: z.string().nullish(),
    mode: z.string().nullish(),
    is_group: z.boolean().nullish(),
    status: z.string().nullish(),
    start_date: z.string().nullish(),
    end_date: z.string().nullish(),
  })
  .passthrough();
export type MayumiTournamentInfo = z.infer<typeof MayumiTournamentInfoSchema>;

export const MayumiMatchInfoSchema = z
  .object({
    match_id: z.string(),
    datetime: z.string().nullish(),
    team1: SimpleInfoSchema.nullish(),
    team2: SimpleInfoSchema.nullish(),
    team1_score: z.number().nullish(),
    team2_score: z.number().nullish(),
    is_winner_bracket: z.boolean().nullish(),
    match_url: z.array(z.string().nullable()).nullish(),
    referee: z.array(SimpleInfoSchema).nullish(),
  })
  .passthrough();

export const MayumiLobbyInfoSchema = z
  .object({
    lobby_name: z.string().nullish(),
    match_id: z.string(),
    datetime: z.string().nullish(),
    match_url: z.array(z.string().nullable()).nullish(),
    participants: z.array(SimpleInfoSchema).nullish(),
    referee: z.array(SimpleInfoSchema).nullish(),
  })
  .passthrough();

export const MayumiScheduleStageSchema = z
  .object({
    stage_name: z.string(),
    is_lobby: z.boolean().nullish(),
    lobby_info: z.array(MayumiLobbyInfoSchema).nullish(),
    match_info: z.array(MayumiMatchInfoSchema).nullish(),
  })
  .passthrough();
export type MayumiScheduleStage = z.infer<typeof MayumiScheduleStageSchema>;

export const MayumiRoundInfoSchema = z
  .object({
    stage_name: z.string(),
    is_lobby: z.boolean().nullish(),
    is_solo_qualifier: z.boolean().nullish(),
    start_time: z.string().nullish(),
    end_time: z.string().nullish(),
  })
  .passthrough();
export type MayumiRoundInfo = z.infer<typeof MayumiRoundInfoSchema>;

export const MayumiMapSchema = z
  .object({
    map_id: z.number().int(),
    map_name: z.string().nullish(),
    mapper: z.string().nullish(),
    diff_name: z.string().nullish(),
    mode: z.string().nullish(),
    /** Free-form pool code: NM, HD, TB, RC, O!M4K, ... */
    mod: z.string().nullish(),
    number: z.number().nullish(),
    metadata_pending: z.boolean().nullish(),
  })
  .passthrough();

export const MayumiPoolStageSchema = z
  .object({
    stage_name: z.string(),
    mod_bracket: z.array(
      z
        .object({
          mod: z.string().nullish(),
          maps: z.array(MayumiMapSchema).nullish(),
        })
        .passthrough(),
    ),
  })
  .passthrough();
export type MayumiPoolStage = z.infer<typeof MayumiPoolStageSchema>;

export const MayumiDrawMatchSchema = z
  .object({
    id: z.string(),
    round_id: z.string(),
    teams: z.array(z.string().nullable()).nullish(),
    scores: z.array(z.number()).nullish(),
    status: z.string().nullish(),
    datetime: z.string().nullish(),
  })
  .passthrough();

export const MayumiDrawSchema = z
  .object({
    state: z
      .object({
        format: z.string().nullish(),
        entrants: z.array(SimpleInfoSchema).nullish(),
        rounds: z
          .array(
            z
              .object({
                id: z.string(),
                name: z.string().nullish(),
                bracket: z.string().nullish(),
                best_of: z.number().nullish(),
                stage_name: z.string().nullish(),
              })
              .passthrough(),
          )
          .nullish(),
        matches: z.array(MayumiDrawMatchSchema).nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();
export type MayumiDraw = z.infer<typeof MayumiDrawSchema>;

export const MayumiPlayersResponseSchema = z
  .object({
    groups: z.array(MayumiGroupSchema).nullish(),
    players: z.array(MayumiPlayerSchema).nullish(),
  })
  .passthrough();

export interface MayumiSnapshot {
  info: MayumiTournamentInfo;
  players: z.infer<typeof MayumiPlayersResponseSchema> | null;
  schedule: MayumiScheduleStage[] | null;
  mapPools: MayumiPoolStage[] | null;
  roundInfo: MayumiRoundInfo[] | null;
  draw: MayumiDraw['state'] | null;
}

export interface MayumiConversionOptions {
  platform: Platform;
  /** Used for matches without a readable date. */
  now?: Date;
}

export interface MayumiConversionResult {
  tournament: Tournament;
  notes: string[];
}

const MODE_RULESET: Record<Exclude<TournamentMode, 'multi' | 'osu'>, RulesetId> = {
  taiko: 1,
  catch: 2,
  mania: 3,
};

/** Mayumi modes are osu!/taiko/fruits/mania/all. */
export function mayumiMode(mode: string | null | undefined): TournamentMode {
  switch ((mode ?? '').trim().toLowerCase()) {
    case 'taiko':
      return 'taiko';
    case 'fruits':
    case 'catch':
      return 'catch';
    case 'mania':
      return 'mania';
    case 'all':
    case 'multi':
      return 'multi';
    default:
      return 'osu';
  }
}

/** Pool code Mayumi uses to the short category osmaRef stores. */
function poolCategory(mod: string | null | undefined): string {
  const raw = (mod ?? '').trim().toUpperCase();
  if (!raw) return 'NM';
  const cleaned = raw.replace(/[^A-Z0-9]/g, '').slice(0, 5);
  return /[A-Z]/.test(cleaned) ? cleaned : 'NM';
}

function slotMods(
  category: string,
  platform: Platform,
): Pick<MappoolSlot, 'requiredMods' | 'allowedMods' | 'freestyle' | 'freemod'> {
  const requiredMods =
    category === 'HD' || category === 'HR' || category === 'DT' || category === 'NC'
      ? [category]
      : [];
  if (platform === 'stable') {
    return { requiredMods, freemod: category === 'FM' };
  }
  return { requiredMods, allowedMods: [], freestyle: category === 'FM' };
}

/** Key-count and mode pools carry their own ruleset; otherwise the tournament mode decides. */
function slotRuleset(category: string, mode: TournamentMode): RulesetId | null {
  if (category.startsWith('OM') || category === '4K' || category === '7K') return 3;
  if (category.startsWith('CTB') || category === 'CATCH') return 2;
  if (category.startsWith('TAIKO')) return 1;
  if (category === 'STD' || category === 'OSU') return 0;
  if (mode === 'multi' || mode === 'osu') return null;
  return MODE_RULESET[mode];
}

function buildFlow(bans: number, bestOf: number): MatchFlow {
  const phases: MatchFlow['phases'] = [];
  if (bans > 0) {
    phases.push({
      action: 'ban',
      countPerTeam: bans,
      order: 'abab',
    });
  }
  phases.push({
    action: 'pick',
    countPerTeam: Math.max(1, Math.min(15, Math.floor((bestOf - 1) / 2))),
    order: 'abab',
  });
  return {
    phases,
    triggers: [],
  };
}

function normalizeBestOf(value: number | null | undefined, stageName: string, notes: string[]): number {
  const requested = Math.round(value ?? 9);
  let bestOf = Number.isFinite(requested) ? Math.min(31, Math.max(3, requested)) : 9;
  if (bestOf % 2 === 0) bestOf += 1;
  if (bestOf !== requested) {
    notes.push(`Stage "${stageName}" best-of ${requested} was adjusted to ${bestOf}.`.slice(0, 500));
  }
  return bestOf;
}

function key(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function validUid(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Converts a Mayumi snapshot into a tournament configuration.
 *
 * `platform` cannot be inferred: it decides whether `FM` is stable Freemod or
 * lazer Freestyle, and the room win condition.
 */
export function convertMayumiToTournament(
  snapshot: MayumiSnapshot,
  options: MayumiConversionOptions,
): MayumiConversionResult {
  const { tournament, notes } = convertMayumiSnapshot(snapshot, options);
  return { tournament, notes };
}

function convertMayumiSnapshot(
  snapshot: MayumiSnapshot,
  options: MayumiConversionOptions,
): MayumiConversionResult & { missingDateExternalIds: Set<string> } {
  const notes: string[] = [];
  const missingDateExternalIds = new Set<string>();
  const now = options.now ?? new Date();
  const info = snapshot.info;
  const name = (info.name ?? '').trim().slice(0, 120) || 'Mayumi tournament';

  const tournament = createEmptyTournament(name, now);
  const abbreviation =
    normalizeAbbreviation(info.abbreviation ?? '') || normalizeAbbreviation(name) || 'MYM';
  tournament.name = name;
  tournament.abbreviation = abbreviation;
  tournament.platform = options.platform;
  tournament.mode = mayumiMode(info.mode);
  tournament.sync = {
    status: 'tracing',
    remote: {
      provider: 'mayumi',
      id: ((info.abbreviation ?? '').trim() || abbreviation).slice(0, 200),
    },
  };
  tournament.revision = 1;
  tournament.teams = [];
  tournament.stages = [];
  tournament.webhooks = [];

  const players = snapshot.players?.players ?? [];
  const groups = snapshot.players?.groups ?? [];
  const playerNames = new Map<number, string>();
  for (const player of players) {
    const uid = validUid(player.uid);
    if (uid === null) continue;
    playerNames.set(uid, (player.name ?? '').trim().slice(0, 64));
  }

  /** Team index by uid: every roster uid maps to its team. */
  const teamByUid = new Map<number, number>();
  const teamByName = new Map<string, number>();
  const teams: Team[] = [];

  const merge = (group: MayumiGroup): number[] => {
    const seen = new Set<number>();
    const merged: number[] = [];
    for (const raw of [...(group.captains ?? []), ...(group.members ?? [])]) {
      const uid = validUid(raw);
      if (uid === null || seen.has(uid)) continue;
      seen.add(uid);
      merged.push(uid);
    }
    return merged;
  };

  const hasTeamConfig = groups.some((group) => merge(group).length > 0);

  const addTeam = (team: Team): void => {
    teams.push(team);
    teamByName.set(key(team.name), team.id);
    for (const member of team.members) teamByUid.set(member.userId, team.id);
  };

  if (hasTeamConfig) {
    for (const group of groups) {
      const uids = merge(group);
      if (uids.length === 0) continue;
      const id = teams.length;
      addTeam({
        id,
        name: (group.name ?? '').trim().slice(0, 64) || `Team ${id + 1}`,
        captainUserId: validUid(group.captains?.[0]) ?? uids[0] ?? null,
        members: uids.map((uid) => ({ userId: uid, username: playerNames.get(uid) ?? '' })),
        seed: null,
      });
    }
  } else {
    // Solo tournament: every player becomes a one-person team.
    const candidates = players.filter((player) => player.player === true);
    const pool = candidates.length > 0 ? candidates : players;
    const seen = new Set<number>();
    for (const player of pool) {
      const uid = validUid(player.uid);
      if (uid === null || seen.has(uid)) continue;
      seen.add(uid);
      const id = teams.length;
      addTeam({
        id,
        name: (player.name ?? '').trim().slice(0, 64) || `Player ${uid}`,
        captainUserId: uid,
        members: [{ userId: uid, username: (player.name ?? '').trim().slice(0, 64) }],
        seed: null,
      });
    }
  }

  // Entrant order is the seed order; the id is `team:<name>` or `player:<uid>`.
  const entrants = snapshot.draw?.entrants ?? [];
  entrants.forEach((entrant, index) => {
    const id = (entrant.id ?? '').trim();
    const seed = index + 1;
    let teamIndex: number | undefined;
    if (id.startsWith('team:')) {
      teamIndex = teamByName.get(key(id.slice(5)));
    } else if (id.startsWith('player:')) {
      const uid = validUid(Number(id.slice(7)));
      if (uid !== null) teamIndex = teamByUid.get(uid);
    }
    if (teamIndex !== undefined) {
      const team = teams.find((entry) => entry.id === teamIndex);
      if (team && team.seed === null) team.seed = seed;
    }
  });

  const drawRounds = snapshot.draw?.rounds ?? [];
  const drawBestOf = new Map<string, number>();
  for (const round of drawRounds) {
    const stageName = (round.stage_name ?? '').trim();
    if (!stageName || typeof round.best_of !== 'number') continue;
    drawBestOf.set(stageName, Math.max(drawBestOf.get(stageName) ?? 0, round.best_of));
  }

  const roundInfo = snapshot.roundInfo ?? [];
  const schedule = snapshot.schedule ?? [];
  const pools = snapshot.mapPools ?? [];

  const roundByStage = new Map<string, MayumiRoundInfo>();
  for (const entry of roundInfo) roundByStage.set(entry.stage_name.trim(), entry);

  // Stage order: the published schedule first, then round-info, then pools.
  const stageNames: string[] = [];
  const pushStage = (stageName: string): void => {
    const trimmed = stageName.trim();
    if (trimmed && !stageNames.includes(trimmed)) stageNames.push(trimmed);
  };
  for (const stage of schedule) pushStage(stage.stage_name);
  for (const round of drawRounds) pushStage(round.stage_name ?? '');
  for (const entry of roundInfo) pushStage(entry.stage_name);
  for (const stage of pools) pushStage(stage.stage_name);

  const isLobbyStage = (stageName: string): boolean => {
    const info2 = roundByStage.get(stageName);
    if (info2?.is_lobby === true) return true;
    const scheduled = schedule.find((stage) => stage.stage_name.trim() === stageName);
    if (!scheduled) return false;
    const matches = scheduled.match_info ?? [];
    const lobbies = scheduled.lobby_info ?? [];
    return lobbies.length > 0 && matches.length === 0;
  };

  const droppedStages: string[] = [];
  const keptStageNames = stageNames.filter((stageName) => {
    const soloQualifier =
      roundByStage.get(stageName)?.is_solo_qualifier === true || isLobbyStage(stageName);
    if (hasTeamConfig && soloQualifier) {
      droppedStages.push(stageName);
      return false;
    }
    return true;
  });
  if (droppedStages.length > 0) {
    notes.push(
      `Dropped qualifier stage(s) because the tournament already has team rosters: ${droppedStages.join(
        ', ',
      )}.`.slice(0, 500),
    );
  }

  const usedMatchIds = new Set<string>();
  const stages: Stage[] = [];

  const resolveTeam = (info2: { uid?: number[] | null; name?: string | null } | null | undefined): number | undefined => {
    if (!info2) return undefined;
    for (const raw of info2.uid ?? []) {
      const uid = validUid(raw);
      if (uid === null) continue;
      const byCaptain = teams.find((team) => team.captainUserId === uid);
      if (byCaptain) return byCaptain.id;
      const byMember = teamByUid.get(uid);
      if (byMember !== undefined) return byMember;
    }
    return teamByName.get(key(info2.name));
  };

  const ensureSoloTeam = (info2: { uid?: number[] | null; name?: string | null } | null | undefined): number | undefined => {
    const uid = validUid(info2?.uid?.[0]);
    if (uid === null) return undefined;
    const existing = teamByUid.get(uid);
    if (existing !== undefined) return existing;
    const id = teams.length;
    const displayName =
      (info2?.name ?? '').trim().slice(0, 64) || playerNames.get(uid) || `Player ${uid}`;
    addTeam({
      id,
      name: displayName,
      captainUserId: uid,
      members: [{ userId: uid, username: playerNames.get(uid) ?? displayName }],
      seed: null,
    });
    return id;
  };

  const roomIdsFromLinks = (links: (string | null)[] | null | undefined): number[] => {
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const entry of links ?? []) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const digits = /(\d+)\s*$/.exec(trimmed);
      if (!digits) continue;
      const roomId = Number(digits[1]);
      if (Number.isInteger(roomId) && roomId > 0 && !seen.has(roomId)) {
        seen.add(roomId);
        ids.push(roomId);
      }
    }
    return ids;
  };

  const cleanMatchUrls = (links: (string | null)[] | null | undefined): string[] =>
    (links ?? [])
      .filter((url): url is string => typeof url === 'string')
      .map((url) => url.trim())
      .filter((url) => url.length > 0)
      .slice(0, 20)
      .map((url) => url.slice(0, 500));

  const refereeIdsOf = (
    referees: { uid?: number[] | null }[] | null | undefined,
  ): number[] => {
    const ids = new Set<number>();
    for (const referee of referees ?? []) {
      for (const uid of referee.uid ?? []) {
        if (Number.isInteger(uid) && uid > 0) ids.add(uid);
      }
    }
    return [...ids];
  };

  const scheduledAtOf = (
    raw: string | null | undefined,
    label: string,
    externalMatchId?: string,
  ): string => {
    const parsed = raw ? Date.parse(raw) : Number.NaN;
    if (!Number.isFinite(parsed)) {
      if (externalMatchId) missingDateExternalIds.add(externalMatchId);
      notes.push(`${label} has no readable date; the import time was used.`.slice(0, 500));
      return now.toISOString();
    }
    return new Date(parsed).toISOString();
  };

  keptStageNames.forEach((stageName) => {
    const lobbyStage = isLobbyStage(stageName) && !hasTeamConfig;
    const bestOf = lobbyStage ? 1 : normalizeBestOf(drawBestOf.get(stageName), stageName, notes);
    // Mayumi only publishes ban counts behind its login wall.
    const bans = 0;

    // Pool.
    const poolStage = pools.find((entry) => entry.stage_name.trim() === stageName);
    const slots: MappoolSlot[] = [];
    const usedBeatmaps = new Set<number>();
    for (const bracket of poolStage?.mod_bracket ?? []) {
      const category = poolCategory(bracket.mod);
      if ((bracket.mod ?? '').trim().toUpperCase() !== category) {
        notes.push(
          `Stage "${stageName}" uses pool code "${bracket.mod}"; it was normalised to "${category}".`.slice(0, 500),
        );
      }
      for (const map of bracket.maps ?? []) {
        const beatmapId = typeof map.map_id === 'number' ? map.map_id : Number.NaN;
        if (!Number.isInteger(beatmapId) || beatmapId <= 0) {
          notes.push(`Stage "${stageName}" contains a map without a valid id; it was skipped.`.slice(0, 500));
          continue;
        }
        if (usedBeatmaps.has(beatmapId)) {
          notes.push(`Stage "${stageName}" lists beatmap ${beatmapId} twice; the duplicate was skipped.`.slice(0, 500));
          continue;
        }
        usedBeatmaps.add(beatmapId);
        slots.push({
          category,
          beatmapId,
          beatmap: {
            title: (map.map_name ?? '').slice(0, 200),
            artist: '',
            mapper: (map.mapper ?? '').slice(0, 100),
            difficultyName: (map.diff_name ?? '').slice(0, 100),
            beatmapsetId: null,
          },
          rulesetId: slotRuleset(category, tournament.mode),
          ...slotMods(category, options.platform),
        });
      }
    }

    const scheduled = schedule.find((entry) => entry.stage_name.trim() === stageName);
    const matches: Match[] = [];

    for (const raw of scheduled?.match_info ?? []) {
      const externalMatchId = (raw.match_id ?? '').trim().slice(0, 128);
      if (!externalMatchId) {
        notes.push(`Stage "${stageName}" contains a match without a valid match_id; it was skipped.`.slice(0, 500));
        continue;
      }
      const label = `Match "${externalMatchId}" in stage "${stageName}"`;
      const one = hasTeamConfig ? resolveTeam(raw.team1) : ensureSoloTeam(raw.team1);
      const two = hasTeamConfig ? resolveTeam(raw.team2) : ensureSoloTeam(raw.team2);
      if (one === undefined || two === undefined) {
        notes.push(
          `${label} has no decided teams${
            (raw.team1?.name ?? raw.team2?.name) ? ` (${raw.team1?.name ?? '?'} vs ${raw.team2?.name ?? '?'})` : ''
          }; it was skipped.`.slice(0, 500),
        );
        continue;
      }
      if (one === two) {
        notes.push(`${label} uses the same team on both sides; it was skipped.`.slice(0, 500));
        continue;
      }
      const rawRed =
        typeof raw.team1_score === 'number' && Number.isFinite(raw.team1_score)
          ? Math.round(raw.team1_score)
          : 0;
      const rawBlue =
        typeof raw.team2_score === 'number' && Number.isFinite(raw.team2_score)
          ? Math.round(raw.team2_score)
          : 0;
      let scoreRed = rawRed;
      let scoreBlue = rawBlue;
      let forfeit: MatchDirection | undefined;
      if (rawRed < 0 || rawBlue < 0) {
        if (rawRed < 0 && rawBlue >= 0) forfeit = 'red';
        else if (rawBlue < 0 && rawRed >= 0) forfeit = 'blue';
        notes.push(`${label} records a forfeit (${rawRed}:${rawBlue}); it was stored as ${Math.max(0, rawRed)}:${Math.max(0, rawBlue)}.`.slice(0, 500));
        scoreRed = Math.max(0, rawRed);
        scoreBlue = Math.max(0, rawBlue);
      }
      const roomIds = roomIdsFromLinks(raw.match_url);
      const activeRoomId = roomIds.length > 0 ? roomIds[roomIds.length - 1]! : null;
      const id = createMatchId(usedMatchIds);
      usedMatchIds.add(id);
      const match: MatchFixture = {
        type: 'match',
        id,
        groupId: null,
        refereeIds: refereeIdsOf(raw.referee),
        scheduledAt: scheduledAtOf(raw.datetime, label, externalMatchId),
        result: {
          scoreRed: Math.max(0, scoreRed),
          scoreBlue: Math.max(0, scoreBlue),
          ...(forfeit !== undefined ? { forfeit } : {}),
          roomIds,
          activeRoomId,
          beatmaps: [],
        },
        teamRedId: one,
        teamBlueId: two,
        roomMode: 'team_versus',
        external: {
          provider: 'mayumi',
          stageName: stageName.slice(0, 200),
          matchId: externalMatchId,
          lobbyName: null,
          matchUrls: cleanMatchUrls(raw.match_url),
        },
      };
      matches.push(match);
    }

    for (const raw of scheduled?.lobby_info ?? []) {
      if (!lobbyStage) continue;
      const externalMatchId = (raw.match_id ?? '').trim().slice(0, 128);
      if (!externalMatchId) {
        notes.push(`Stage "${stageName}" contains a lobby without a valid match_id; it was skipped.`.slice(0, 500));
        continue;
      }
      const label = `Lobby "${raw.lobby_name ?? externalMatchId}" in stage "${stageName}"`;
      const teamIds: number[] = [];
      for (const participant of raw.participants ?? []) {
        const teamId = ensureSoloTeam(participant);
        if (teamId !== undefined && !teamIds.includes(teamId)) teamIds.push(teamId);
      }
      if (teamIds.length === 0) {
        notes.push(`${label} has no participants yet; it was skipped.`.slice(0, 500));
        continue;
      }
      const roomIds = roomIdsFromLinks(raw.match_url);
      const activeRoomId = roomIds.length > 0 ? roomIds[roomIds.length - 1]! : null;
      const id = createMatchId(usedMatchIds);
      usedMatchIds.add(id);
      const match: LobbyFixture = {
        type: 'lobby',
        id,
        groupId: null,
        refereeIds: refereeIdsOf(raw.referee),
        scheduledAt: scheduledAtOf(raw.datetime, label, externalMatchId),
        result: {
          roomIds,
          activeRoomId,
          beatmaps: [],
        },
        teamIds,
        roomMode: 'head_to_head',
        external: {
          provider: 'mayumi',
          stageName: stageName.slice(0, 200),
          matchId: externalMatchId,
          lobbyName: raw.lobby_name ? raw.lobby_name.slice(0, 64) : null,
          matchUrls: cleanMatchUrls(raw.match_url),
        },
      };
      matches.push(match);
    }

    const hasMatch = matches.some((entry) => entry.type === 'match');
    const effectiveBestOf =
      hasMatch && bestOf < 3
        ? normalizeBestOf(drawBestOf.get(stageName), stageName, notes)
        : bestOf;
    const stage: Stage = {
      name: stageName.slice(0, 64),
      type: 'knockout',
      ...(options.platform === 'stable' ? { winCondition: 'score_v2' as const } : {}),
      winByRuleId: BUILTIN_WIN_BY_RULE_ID,
      slots,
      flow: lobbyStage && !hasMatch ? null : buildFlow(bans, Math.max(3, effectiveBestOf)),
      matches,
    };
    stages.push(stage);
  });

  tournament.stages = stages;
  tournament.teams = teams;
  tournament.teamSize =
    teams.length === 0
      ? 1
      : hasTeamConfig
        ? Math.min(16, Math.max(1, ...teams.map((team) => team.members.length)))
        : 1;

  const matchCount = stages.reduce((total, stage) => total + stage.matches.length, 0);
  if (matchCount === 0) {
    notes.push('The schedule contains no matches that could be converted.');
  }
  if (snapshot.mapPools === null) {
    notes.push('Mayumi returned no published mappool; stages were created without beatmaps.');
  }
  if (snapshot.draw === null) {
    notes.push('The public draw is not published; best-of values fall back to the defaults.');
  }

  return { tournament: TournamentSchema.parse(tournament), notes, missingDateExternalIds };
}

/* -------------------------------------------------------------------------- *
 * Tracing
 *
 * The public Mayumi API exposes no revision or ETag, so a tracked tournament is
 * refreshed by converting the current snapshot and merging it into the local
 * copy entity by entity. Mayumi owns the roster, the stage order and the pool;
 * everything the public API cannot express (best-of, flow, triggers, webhooks,
 * Win-by, platform, local scores) is kept from the local tournament.
 * -------------------------------------------------------------------------- */

export interface MayumiMergeOptions {
  /** Reference timestamp passed to conversion when a remote match omits a date. */
  now?: Date;
}

export interface MayumiMergeResult {
  tournament: Tournament;
  changed: boolean;
  /** Conversion and merge notes, e.g. dropped matches or references. */
  notes: string[];
}

function nameKey(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function sameMayumiMatch(left: Match, right: Match): boolean {
  if (left.external?.provider !== 'mayumi' || right.external?.provider !== 'mayumi') return false;
  return left.external.matchId === right.external.matchId;
}

/** Every name a stage is known by: its own name and the Mayumi stage names of its matches. */
function stageKeyNames(stage: Stage): string[] {
  const names = new Set<string>();
  for (const match of stage.matches) {
    if (match.external?.provider !== 'mayumi') continue;
    const stageName = match.external.stageName.trim();
    if (stageName) names.add(nameKey(stageName));
  }
  const local = nameKey(stage.name);
  if (local) names.add(local);
  return [...names];
}

function findLocalTeam(local: readonly Team[], incoming: Team, taken: Set<number>): Team | null {
  const available = (team: Team): boolean => !taken.has(team.id);
  if (incoming.captainUserId !== null) {
    const byCaptain = local.find(
      (team) => available(team) && team.captainUserId === incoming.captainUserId,
    );
    if (byCaptain) return byCaptain;
  }
  for (const member of incoming.members) {
    const byMember = local.find(
      (team) =>
        available(team) && team.members.some((entry) => entry.userId === member.userId),
    );
    if (byMember) return byMember;
  }
  return local.find((team) => available(team) && nameKey(team.name) === nameKey(incoming.name)) ?? null;
}

interface MergedTeams {
  teams: Team[];
  /** Merged team id per incoming team index, in incoming order. */
  ids: number[];
}

function mergeTeams(local: readonly Team[], incoming: readonly Team[]): MergedTeams {
  const teams = local.map((team) => ({
    ...team,
    members: team.members.map((member) => ({ ...member })),
  }));
  const taken = new Set<number>();
  let nextId = teams.reduce((max, team) => Math.max(max, team.id), -1) + 1;
  const ids: number[] = [];

  for (const team of incoming) {
    const existing = findLocalTeam(teams, team, taken);
    if (existing) {
      taken.add(existing.id);
      const usernames = new Map(existing.members.map((member) => [member.userId, member.username]));
      existing.name = team.name;
      existing.captainUserId = team.captainUserId;
      existing.seed = team.seed;
      existing.members = team.members.map((member) => ({
        userId: member.userId,
        username: member.username || usernames.get(member.userId) || '',
      }));
      ids.push(existing.id);
      continue;
    }
    const created: Team = {
      ...team,
      id: nextId,
      members: team.members.map((member) => ({ ...member })),
    };
    nextId += 1;
    taken.add(created.id);
    teams.push(created);
    ids.push(created.id);
  }

  // Teams Mayumi no longer lists are dropped; ids are never reused in a merge.
  return { teams: teams.filter((team) => taken.has(team.id)), ids };
}

function mergeBeatmap(
  local: MappoolBeatmapMeta | null | undefined,
  remote: MappoolBeatmapMeta | null | undefined,
): MappoolBeatmapMeta | null {
  if (!local) return remote ?? null;
  if (!remote) return local;
  const coverUrl = local.coverUrl || remote.coverUrl;
  const mode = remote.mode || local.mode;
  return {
    title: remote.title || local.title,
    artist: local.artist || remote.artist,
    mapper: remote.mapper || local.mapper,
    difficultyName: remote.difficultyName || local.difficultyName,
    ...(mode ? { mode } : {}),
    beatmapsetId: local.beatmapsetId ?? remote.beatmapsetId,
    ...(coverUrl ? { coverUrl } : {}),
  };
}

/**
 * The pool belongs to Mayumi: slots follow the remote list even when it is
 * empty, so a withdrawn pool clears the local stage. Beatmaps that survive keep
 * their local mods and metadata cache so edits and covers stay attached.
 */
function mergeSlots(
  local: readonly MappoolSlot[],
  incoming: readonly MappoolSlot[],
  platform: Platform,
): MappoolSlot[] {
  return incoming.map((slot) => {
    const existing = local.find((entry) => entry.beatmapId === slot.beatmapId);
    const sameCategory =
      existing !== undefined &&
      existing.category.trim().toUpperCase() === slot.category.trim().toUpperCase();
    const source = sameCategory ? existing : slot;
    const base: MappoolSlot = {
      category: slot.category,
      beatmapId: slot.beatmapId,
      rulesetId: source.rulesetId,
      requiredMods: [...source.requiredMods],
      beatmap: mergeBeatmap(existing?.beatmap, slot.beatmap),
    };
    if (platform === 'stable') {
      base.freemod = source.freemod ?? false;
      return base;
    }
    base.allowedMods = [...(source.allowedMods ?? [])];
    base.freestyle = source.freestyle ?? false;
    return base;
  });
}

function mergeRoomLinks(
  local: { roomIds: number[]; activeRoomId: number | null } | undefined,
  incoming: { roomIds: number[]; activeRoomId: number | null },
): { roomIds: number[]; activeRoomId: number | null } {
  const roomIds: number[] = [];
  for (const id of [...(local?.roomIds ?? []), ...incoming.roomIds]) {
    if (!roomIds.includes(id)) roomIds.push(id);
  }
  const preferred = local?.activeRoomId ?? incoming.activeRoomId;
  const activeRoomId =
    preferred !== null && roomIds.includes(preferred)
      ? preferred
      : (roomIds[roomIds.length - 1] ?? null);
  return { roomIds, activeRoomId };
}

/** Score fields prefer whichever side actually recorded a result. */
function mergeMatchResult(
  local: MatchFixtureResult | undefined,
  incoming: MatchFixtureResult,
): MatchFixtureResult {
  if (!local) return incoming;
  const { roomIds, activeRoomId } = mergeRoomLinks(local, incoming);
  const localScored =
    local.scoreRed > 0 || local.scoreBlue > 0 || local.beatmaps.length > 0;
  const remoteScored =
    incoming.scoreRed > 0 || incoming.scoreBlue > 0 || incoming.forfeit != null;
  const useRemote = remoteScored || !localScored;
  const rawForfeit = useRemote
    ? (incoming.forfeit ?? local.forfeit)
    : (local.forfeit ?? incoming.forfeit);
  const forfeit = rawForfeit === 'red' || rawForfeit === 'blue' ? rawForfeit : undefined;
  return {
    scoreRed: useRemote ? incoming.scoreRed : local.scoreRed,
    scoreBlue: useRemote ? incoming.scoreBlue : local.scoreBlue,
    ...(forfeit !== undefined ? { forfeit } : {}),
    roomIds,
    activeRoomId,
    beatmaps: local.beatmaps,
  };
}

function mergeLobbyResult(
  local: LobbyFixtureResult | undefined,
  incoming: LobbyFixtureResult,
): LobbyFixtureResult {
  if (!local) return incoming;
  const { roomIds, activeRoomId } = mergeRoomLinks(local, incoming);
  return {
    roomIds,
    activeRoomId,
    beatmaps: local.beatmaps,
  };
}

function mergeMatch(
  local: Match | undefined,
  incoming: Match,
  teamIds: readonly number[],
  groupTeamSets: ReadonlyMap<number, ReadonlySet<number>>,
  usedMatchIds: Set<string>,
  missingDateExternalIds: ReadonlySet<string>,
  stageName: string,
  notes: string[],
): Match {
  const remap = (id: number): number => teamIds[id] ?? id;
  const participants = (match: Match): number[] =>
    match.type === 'match' ? [match.teamRedId, match.teamBlueId] : match.teamIds;

  const mapped = participants(incoming).map(remap);
  const normalized = [...new Set(mapped)];
  const effectiveParticipants =
    incoming.type === 'lobby'
      ? (normalized.length > 0 ? normalized : incoming.teamIds)
      : normalized.length < 2
        ? [remap(incoming.teamRedId), remap(incoming.teamBlueId)]
        : [normalized[0]!, normalized[1]!];

  let groupId: number | null = null;
  if (local?.groupId !== null && local?.groupId !== undefined) {
    const members = groupTeamSets.get(local.groupId);
    if (members && effectiveParticipants.every((teamId) => members.has(teamId))) {
      groupId = local.groupId;
    } else if (members) {
      notes.push(
        `Stage "${stageName}" match "${incoming.external?.matchId ?? local.id}": cleared groupId ${local.groupId} because participants are no longer all in that group.`.slice(0, 500),
      );
    }
  }

  const id = local ? local.id : createMatchId(usedMatchIds);
  usedMatchIds.add(id);
  const keepLocalDate =
    local &&
    incoming.external?.matchId !== undefined &&
    missingDateExternalIds.has(incoming.external.matchId);
  const base = {
    id,
    groupId,
    refereeIds: incoming.refereeIds,
    scheduledAt: keepLocalDate ? local.scheduledAt : incoming.scheduledAt,
    ...(incoming.external ? { external: incoming.external } : {}),
    roomMode: local?.roomMode ?? incoming.roomMode,
  };

  if (incoming.type === 'lobby') {
    const localLobby = local?.type === 'lobby' ? local.result : undefined;
    return {
      ...base,
      type: 'lobby',
      teamIds: effectiveParticipants,
      result: mergeLobbyResult(localLobby, incoming.result),
    };
  }
  const localMatch = local?.type === 'match' ? local.result : undefined;
  const result = mergeMatchResult(localMatch, incoming.result);
  return {
    ...base,
    type: 'match',
    teamRedId: effectiveParticipants[0]!,
    teamBlueId: effectiveParticipants[1]!,
    result,
  };
}

function mergeStage(
  local: Stage | null,
  incoming: Stage,
  teamIds: readonly number[],
  usedMatchIds: Set<string>,
  platform: Platform,
  localMatchByExternalId: ReadonlyMap<string, Match>,
  consumedLocalMatchIds: Set<string>,
  missingDateExternalIds: ReadonlySet<string>,
  notes: string[],
): Stage {
  const teamIdSet = new Set(teamIds);
  const isGroup = local ? local.type === 'group' : incoming.type === 'group';
  const groups = isGroup
    ? (local && local.type === 'group' ? local.groups : incoming.type === 'group' ? incoming.groups : [])
        .map((group) => ({
          ...group,
          teamIds: [...new Set(group.teamIds.filter((id) => teamIdSet.has(id)))],
        }))
    : [];
  const groupTeamSets = new Map<number, ReadonlySet<number>>(
    groups.map((group) => [group.id, new Set(group.teamIds)]),
  );

  const matches = incoming.matches.map((match) => {
    let matchedLocal = local?.matches.find(
      (entry) => !consumedLocalMatchIds.has(entry.id) && sameMayumiMatch(entry, match),
    );
    if (!matchedLocal && match.external?.provider === 'mayumi') {
      const crossStage = localMatchByExternalId.get(match.external.matchId);
      if (crossStage && !consumedLocalMatchIds.has(crossStage.id)) {
        matchedLocal = crossStage;
      }
    }
    if (matchedLocal) consumedLocalMatchIds.add(matchedLocal.id);
    return mergeMatch(
      matchedLocal,
      match,
      teamIds,
      groupTeamSets,
      usedMatchIds,
      missingDateExternalIds,
      incoming.name,
      notes,
    );
  });

  const hasMatch = matches.some((entry) => entry.type === 'match');
  const flow = local
    ? (local.flow === null && hasMatch ? (incoming.flow ?? buildFlow(0, 9)) : local.flow)
    : incoming.flow;

  const winCondition =
    platform === 'stable'
      ? (local?.winCondition ?? incoming.winCondition ?? 'score_v2')
      : undefined;
  const base = {
    name: incoming.name,
    ...(winCondition !== undefined ? { winCondition } : {}),
    winByRuleId: local ? local.winByRuleId : incoming.winByRuleId,
    flow,
    slots: mergeSlots(local?.slots ?? [], incoming.slots, platform),
    matches,
  };
  if (isGroup) {
    return {
      ...base,
      type: 'group',
      groups,
    };
  }
  return {
    ...base,
    type: 'knockout',
  };
}

function idSet(stages: readonly Stage[]): Set<string> {
  const used = new Set<string>();
  for (const stage of stages) for (const match of stage.matches) used.add(match.id);
  return used;
}

/** Stable JSON so key order differences are not mistaken for changes. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = canonical(record[key]);
    return sorted;
  }
  return value;
}

function normalizeStageForSignature(stage: Stage, platform: Platform): unknown {
  return {
    ...stage,
    winCondition: platform === 'stable' ? (stage.winCondition ?? 'score_v2') : undefined,
    slots: stage.slots.map((slot) => {
      if (platform === 'stable') {
        return {
          category: slot.category,
          beatmapId: slot.beatmapId,
          rulesetId: slot.rulesetId,
          requiredMods: slot.requiredMods,
          beatmap: slot.beatmap,
          freemod: Boolean(slot.freemod),
        };
      }
      return {
        category: slot.category,
        beatmapId: slot.beatmapId,
        rulesetId: slot.rulesetId,
        requiredMods: slot.requiredMods,
        beatmap: slot.beatmap,
        allowedMods: slot.allowedMods ?? [],
        freestyle: Boolean(slot.freestyle),
      };
    }),
    matches: stage.matches.map((match) => {
      if (match.type !== 'match') return match;
      const forfeit =
        match.result.forfeit === 'red' || match.result.forfeit === 'blue'
          ? match.result.forfeit
          : undefined;
      return {
        ...match,
        result: {
          ...match.result,
          ...(forfeit !== undefined ? { forfeit } : { forfeit: undefined }),
        },
      };
    }),
  };
}

/** Field set compared to decide whether a merge actually changed the document. */
function contentSignature(tournament: Tournament): string {
  return JSON.stringify(
    canonical({
      name: tournament.name,
      abbreviation: tournament.abbreviation,
      platform: tournament.platform,
      mode: tournament.mode,
      teamSize: tournament.teamSize,
      teams: tournament.teams,
      stages: tournament.stages.map((stage) =>
        normalizeStageForSignature(stage, tournament.platform),
      ),
    }),
  );
}

/**
 * Merges the current Mayumi snapshot into a local tournament.
 *
 * Keeps local ids (tournament, teams, matches) so room sessions and saved
 * scores stay attached, and reports `changed: false` when Mayumi has nothing
 * new; the caller then skips the write entirely.
 */
export function mergeMayumiSnapshot(
  existing: Tournament,
  snapshot: MayumiSnapshot,
  options: MayumiMergeOptions = {},
): MayumiMergeResult {
  const converted = convertMayumiSnapshot(snapshot, {
    platform: existing.platform,
    now: options.now,
  });
  const notes = [...converted.notes];
  const incoming = converted.tournament;
  const mergedTeams = mergeTeams(existing.teams, incoming.teams);

  const localMatchByExternalId = new Map<string, Match>();
  for (const stage of existing.stages) {
    for (const match of stage.matches) {
      if (match.external?.provider === 'mayumi' && !localMatchByExternalId.has(match.external.matchId)) {
        localMatchByExternalId.set(match.external.matchId, match);
      }
    }
  }
  const consumedLocalMatchIds = new Set<string>();
  const usedMatchIds = idSet(existing.stages);
  const usedStageIndices = new Set<number>();
  const stages = incoming.stages.map((stage) => {
    const names = stageKeyNames(stage);
    const localIndex = existing.stages.findIndex(
      (entry, index) =>
        !usedStageIndices.has(index) && stageKeyNames(entry).some((name) => names.includes(name)),
    );
    const local = localIndex >= 0 ? existing.stages[localIndex]! : null;
    if (localIndex >= 0) usedStageIndices.add(localIndex);
    return mergeStage(
      local,
      stage,
      mergedTeams.ids,
      usedMatchIds,
      existing.platform,
      localMatchByExternalId,
      consumedLocalMatchIds,
      converted.missingDateExternalIds,
      notes,
    );
  });

  existing.stages.forEach((stage, index) => {
    if (usedStageIndices.has(index)) return;
    notes.push(
      `Stage "${stage.name}" is no longer published on Mayumi; it was removed.`.slice(0, 500),
    );
  });

  const merged: Tournament = {
    ...existing,
    name: incoming.name,
    abbreviation: incoming.abbreviation,
    mode: incoming.mode,
    teamSize: incoming.teamSize,
    teams: mergedTeams.teams,
    stages,
  };

  const changed = contentSignature(merged) !== contentSignature(existing);
  return { tournament: merged, changed, notes };
}

/** One entry of `/api/tournament-summaries`. */
export const MayumiTournamentSummarySchema = z
  .object({
    name: z.string(),
    abbreviation: z.string(),
    status: z.string().nullish(),
    description: z.string().nullish(),
    start_date: z.string().nullish(),
    end_date: z.string().nullish(),
    mode: z.string().nullish(),
  })
  .passthrough();
export type MayumiTournamentSummaryPayload = z.infer<typeof MayumiTournamentSummarySchema>;

export type MayumiOpenState = 'open' | 'closed' | 'unknown';

/**
 * Whether `now` falls inside the published date range.
 *
 * Mayumi stores `start_date` either as `YYYY-MM-DD` or as an ISO timestamp and
 * `end_date` as `YYYY-MM-DD`; both are treated as UTC. A missing or unreadable
 * date cannot be judged, which callers must not treat as "closed" when
 * deciding whether an import is allowed.
 */
export function mayumiOpenState(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  now: Date = new Date(),
): MayumiOpenState {
  const start = parseBound(startDate, 'start');
  const end = parseBound(endDate, 'end');
  if (start === null || end === null) return 'unknown';
  const at = now.getTime();
  return at >= start && at <= end ? 'open' : 'closed';
}

function parseBound(value: string | null | undefined, edge: 'start' | 'end'): number | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const plainDate = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const parsed = Date.parse(plainDate ? `${raw}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}Z` : raw);
  return Number.isFinite(parsed) ? parsed : null;
}
