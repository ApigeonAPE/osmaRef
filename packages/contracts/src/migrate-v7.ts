import { BUILTIN_WIN_BY_RULE_ID } from './winby';
import {
  MATCH_ID_PATTERN,
  TOURNAMENT_SCHEMA_VERSION,
  TournamentSchema,
  computeSlotLabels,
  createMatchId,
  createTournamentId,
  deriveBestOf,
  emptyAutomationMessages,
  normalizeRoomMode,
  type EmbeddedWinByRule,
  type FlowAction,
  type FlowPhase,
  type FlowPhaseOrder,
  type FlowTrigger,
  type MappoolSlot,
  type MatchExternal,
  type MatchFlow,
  type MatchType,
  type Platform,
  type RoomWinCondition,
  type Stage,
  type Tournament,
  type TournamentMode,
} from './tournament';

/**
 * Lossless migration from the legacy v7 tournament model (`schemaVersion: 7`)
 * to the v10 tournament model (`version: 10`).
 *
 * Used by both:
 * - JSON file import (`preserveLocalCoverUrls: false`, optional `resolveWinByRule`), and
 * - Local SQLite / JsonStore v6 -> v7 upgrades (`preserveLocalCoverUrls: true`).
 */

export interface V7StageMigrationContext {
  phaseIdToStepId: Map<string, string>;
  triggerIdToIndex: Map<string, string>;
  slotLabelMap: Map<string, string>;
}

export interface V7TournamentMigrationContext {
  matchIdMap: Map<string, string>;
  stageByOldMatchId: Map<string, V7StageMigrationContext>;
}

export interface MigrateV7Options {
  /** Keep `osmaref-cover:` URLs (true for local DB upgrades, false for portable imports). */
  preserveLocalCoverUrls: boolean;
  /**
   * Optional lookup used during JSON import to keep locally installed custom
   * Win-by rules (and collect them for `winByRules`). When omitted, stage
   * `winByRuleId` values are kept as-is (local DB upgrade).
   */
  resolveWinByRule?: (ruleId: string) => EmbeddedWinByRule | null;
  /** Reuse match IDs already allocated for the parent tournament (for session snapshots). */
  existingMatchIdMap?: ReadonlyMap<string, string>;
}

export interface MigrateV7Result {
  tournament: Tournament;
  winByRules: EmbeddedWinByRule[];
  notes: string[];
  context: V7TournamentMigrationContext;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns true when `raw` looks like a legacy v7 tournament document/object. */
export function isV7TournamentInput(raw: unknown): raw is Record<string, unknown> {
  return isRecord(raw) && raw['schemaVersion'] === 7 && !('version' in raw);
}

const VALID_PLATFORMS = new Set<Platform>(['stable', 'lazer']);
const VALID_MODES = new Set<TournamentMode>(['osu', 'taiko', 'catch', 'mania', 'multi']);
const VALID_WIN_CONDITIONS = new Set<RoomWinCondition>(['score', 'score_v2', 'accuracy', 'combo']);
const VALID_FLOW_ACTIONS = new Set<FlowAction>(['protect', 'ban', 'pick']);
const VALID_FLOW_ORDERS = new Set<FlowPhaseOrder>(['abab', 'aabb', 'abba']);

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function asNonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function asTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value))) {
    return value;
  }
  return fallback;
}

function asUtcTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) {
      return value.endsWith('Z') ? value : new Date(ms).toISOString();
    }
  }
  return fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

function normalizeCategory(
  rawCategory: unknown,
  rawLabel: unknown,
  notes: string[],
  stageName: string,
  beatmapId: number,
): string {
  const cleaned = (typeof rawCategory === 'string' ? rawCategory : '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (cleaned.length > 0 && /[A-Z]/.test(cleaned) && cleaned.length <= 5) {
    return cleaned;
  }
  if (cleaned.length > 5 && /[A-Z]/.test(cleaned)) {
    const truncated = cleaned.slice(0, 5);
    if (/[A-Z]/.test(truncated)) {
      notes.push(`Stage "${stageName}" beatmap ${beatmapId}: truncated category "${cleaned}" to "${truncated}".`);
      return truncated;
    }
  }
  // Numeric-only category: try prefix from the old label, else prepend 'M'.
  const labelLetters = (typeof rawLabel === 'string' ? rawLabel : '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const candidate =
    cleaned.length > 0
      ? `${labelLetters.slice(0, 1) || 'M'}${cleaned}`.slice(0, 5)
      : (labelLetters.slice(0, 5) || 'NM');
  notes.push(
    `Stage "${stageName}" beatmap ${beatmapId}: normalized category "${String(rawCategory ?? '')}" to "${candidate}".`,
  );
  return candidate;
}

function normalizeRoomLinks(rawRoomIds: unknown, rawActiveRoomId: unknown): {
  roomIds: number[];
  activeRoomId: number | null;
} {
  const seen = new Set<number>();
  const roomIds: number[] = [];
  if (Array.isArray(rawRoomIds)) {
    for (const entry of rawRoomIds) {
      const id = asPositiveInt(entry);
      if (id !== null && !seen.has(id)) {
        seen.add(id);
        roomIds.push(id);
      }
    }
  }
  const activeRoomId = asPositiveInt(rawActiveRoomId);
  if (activeRoomId !== null && !seen.has(activeRoomId)) {
    roomIds.push(activeRoomId);
  }
  return { roomIds, activeRoomId };
}

function migrateScores(rawScores: unknown): Array<{
  userId: number | null;
  username: string;
  score: number;
  passed: boolean;
}> {
  if (!Array.isArray(rawScores)) return [];
  const scores: Array<{
    userId: number | null;
    username: string;
    score: number;
    passed: boolean;
  }> = [];
  for (const entry of rawScores) {
    if (!isRecord(entry)) continue;
    const rawUserId = entry['userId'];
    // v7 allowed 0 for unknown players; v10 requires positive int or null.
    const userId = asPositiveInt(rawUserId);
    const username = typeof entry['username'] === 'string' ? entry['username'].slice(0, 64) : '';
    const score = asNonNegativeInt(entry['score']) ?? 0;
    const passed = typeof entry['passed'] === 'boolean' ? entry['passed'] : true;
    scores.push({ userId, username, score, passed });
  }
  return scores;
}

function migrateExternal(rawSource: unknown): MatchExternal | undefined {
  if (!isRecord(rawSource) || rawSource['provider'] !== 'mayumi') return undefined;
  const stageName = asNonEmptyString(rawSource['stageName']);
  const matchId = asNonEmptyString(rawSource['matchId']);
  if (!stageName || !matchId) return undefined;
  const lobbyName =
    typeof rawSource['lobbyName'] === 'string' ? rawSource['lobbyName'].slice(0, 64) : null;
  const matchUrls = asStringArray(rawSource['matchUrls']).slice(0, 20).map((u) => u.slice(0, 500));
  return {
    provider: 'mayumi',
    stageName: stageName.slice(0, 200),
    matchId: matchId.slice(0, 128),
    lobbyName,
    matchUrls,
  };
}

function migrateTrigger(raw: Record<string, unknown>): FlowTrigger {
  const rawSubject = raw['subject'];
  const subject: 'red' | 'blue' =
    rawSubject === 'team_two' || rawSubject === 'blue' ? 'blue' : 'red';
  const threshold = Math.max(1, Math.min(31, asPositiveInt(raw['threshold']) ?? 1));
  const rawRepeat = raw['repeatEvery'];
  const repeatEvery =
    rawRepeat === null || rawRepeat === undefined
      ? 0
      : Math.max(0, Math.min(31, asNonNegativeInt(rawRepeat) ?? 0));
  const grantTo: 'subject' | 'opponent' =
    raw['grantTo'] === 'subject' ? 'subject' : 'opponent';
  const action: FlowAction = VALID_FLOW_ACTIONS.has(raw['action'] as FlowAction)
    ? (raw['action'] as FlowAction)
    : 'ban';
  const count = Math.max(1, Math.min(10, asPositiveInt(raw['count']) ?? 1));
  return { subject, threshold, repeatEvery, grantTo, action, count };
}

function migrateSync(rawSource: unknown): Tournament['sync'] {
  if (isRecord(rawSource) && rawSource['provider'] === 'mayumi') {
    const rawRemoteId = asNonEmptyString(rawSource['remoteId']);
    if (rawRemoteId) {
      const id = rawRemoteId.startsWith('mayumi:')
        ? rawRemoteId.slice('mayumi:'.length)
        : rawRemoteId;
      if (id.length > 0) {
        return {
          status: rawSource['tracing'] === true ? 'tracing' : 'local',
          remote: { provider: 'mayumi', id: id.slice(0, 200) },
        };
      }
    }
  }
  return { status: 'local' };
}

function mapBeatmapWinner(rawWinner: unknown): 'red' | 'blue' | null {
  if (rawWinner === 'team_one' || rawWinner === 'red') return 'red';
  if (rawWinner === 'team_two' || rawWinner === 'blue') return 'blue';
  return null;
}

export function migrateV7TournamentToV10(
  raw: unknown,
  options: MigrateV7Options,
): MigrateV7Result {
  if (!isRecord(raw)) {
    throw new Error('v7 tournament must be an object');
  }
  if (raw['schemaVersion'] !== 7) {
    throw new Error(`expected schemaVersion 7, got ${String(raw['schemaVersion'])}`);
  }

  const name = asNonEmptyString(raw['name']);
  if (!name) throw new Error('v7 tournament is missing a valid name');

  const abbreviation = asNonEmptyString(raw['abbreviation']);
  if (!abbreviation) throw new Error('v7 tournament is missing a valid abbreviation');

  const platform = raw['platform'];
  if (!VALID_PLATFORMS.has(platform as Platform)) {
    throw new Error(`v7 tournament has invalid platform "${String(platform)}"`);
  }
  const typedPlatform = platform as Platform;

  const mode = raw['mode'];
  if (!VALID_MODES.has(mode as TournamentMode)) {
    throw new Error(`v7 tournament has invalid mode "${String(mode)}"`);
  }
  const typedMode = mode as TournamentMode;

  const now = new Date().toISOString();
  const rawTeamSize = asPositiveInt(raw['teamSize']);
  const teamSize = rawTeamSize !== null && rawTeamSize <= 16 ? rawTeamSize : 4;

  const notes: string[] = [];
  const winByRules: EmbeddedWinByRule[] = [];
  const seenWinByRuleIds = new Set<string>();
  const context: V7TournamentMigrationContext = {
    matchIdMap: new Map(),
    stageByOldMatchId: new Map(),
  };

  // Teams
  const rawTeams = Array.isArray(raw['teams']) ? raw['teams'] : [];
  const teams: Tournament['teams'] = [];
  const validTeamIds = new Set<number>();
  for (const entry of rawTeams) {
    if (!isRecord(entry)) continue;
    const teamId = asNonNegativeInt(entry['id']);
    const teamName = asNonEmptyString(entry['name']);
    if (teamId === null || !teamName || validTeamIds.has(teamId)) continue;
    validTeamIds.add(teamId);
    const members: Array<{ userId: number; username: string }> = [];
    const seenMemberIds = new Set<number>();
    if (Array.isArray(entry['members'])) {
      for (const m of entry['members']) {
        if (!isRecord(m)) continue;
        const userId = asPositiveInt(m['userId']);
        if (userId === null) continue;
        if (seenMemberIds.has(userId)) {
          notes.push(`Team "${teamName}": skipped duplicate member ${userId}.`);
          continue;
        }
        seenMemberIds.add(userId);
        const username = typeof m['username'] === 'string' ? m['username'].slice(0, 64) : '';
        members.push({ userId, username });
      }
    }
    const rawCaptain = asPositiveInt(entry['captainUserId']);
    let captainUserId = rawCaptain;
    if (rawCaptain !== null && !seenMemberIds.has(rawCaptain)) {
      notes.push(
        `Team "${teamName}": cleared captain ${rawCaptain} because they are not in members.`,
      );
      captainUserId = null;
    }
    teams.push({
      id: teamId,
      name: teamName.slice(0, 64),
      captainUserId,
      members,
      seed: asNonNegativeInt(entry['seed']),
    });
  }

  // Stages sorted by `order` (stable fallback to original index).
  const rawStages = Array.isArray(raw['stages']) ? raw['stages'] : [];
  const sortedStages = rawStages
    .map((entry, index) => ({ entry, index }))
    .filter((item): item is { entry: Record<string, unknown>; index: number } => isRecord(item.entry))
    .sort((a, b) => {
      const orderA = asNonNegativeInt(a.entry['order']) ?? a.index;
      const orderB = asNonNegativeInt(b.entry['order']) ?? b.index;
      return orderA - orderB || a.index - b.index;
    });

  const usedMatchIds = new Set<string>();
  const stages: Stage[] = [];

  for (const { entry: rawStage } of sortedStages) {
    const stageName = (asNonEmptyString(rawStage['name']) ?? 'Stage').slice(0, 64);
    const stageType = rawStage['type'] === 'group' ? 'group' : 'knockout';

    // Groups (group stages only).
    const groupIdMap = new Map<string, number>();
    const usedGroupIds = new Set<number>();
    const groups: Array<{ id: number; name: string; teamIds: number[] }> = [];
    const groupTeamSets = new Map<number, Set<number>>();
    if (stageType === 'group' && Array.isArray(rawStage['groups'])) {
      const assignedTeams = new Set<number>();
      for (const g of rawStage['groups']) {
        if (!isRecord(g)) continue;
        const oldGroupId = typeof g['id'] === 'string' ? g['id'] : String(g['id'] ?? '');
        const groupName = (asNonEmptyString(g['name']) ?? 'Group').slice(0, 64);
        let newGroupId: number | null = null;
        if (/^\d+$/.test(oldGroupId)) {
          const parsedId = Number(oldGroupId);
          if (Number.isInteger(parsedId) && parsedId >= 0 && !usedGroupIds.has(parsedId)) {
            newGroupId = parsedId;
          }
        }
        if (newGroupId === null) {
          let candidate = 0;
          while (usedGroupIds.has(candidate)) candidate += 1;
          newGroupId = candidate;
        }
        usedGroupIds.add(newGroupId);
        if (oldGroupId) groupIdMap.set(oldGroupId, newGroupId);
        const groupTeamIds: number[] = [];
        const localSeen = new Set<number>();
        if (Array.isArray(g['teamIds'])) {
          for (const tid of g['teamIds']) {
            if (typeof tid !== 'number' || !Number.isInteger(tid) || !validTeamIds.has(tid)) {
              continue;
            }
            if (localSeen.has(tid)) {
              notes.push(`Stage "${stageName}" group "${groupName}": skipped duplicate team ${tid}.`);
              continue;
            }
            if (assignedTeams.has(tid)) {
              notes.push(
                `Stage "${stageName}" group "${groupName}": removed team ${tid} because it is already in another group.`,
              );
              continue;
            }
            localSeen.add(tid);
            assignedTeams.add(tid);
            groupTeamIds.push(tid);
          }
        }
        groups.push({ id: newGroupId, name: groupName, teamIds: groupTeamIds });
        groupTeamSets.set(newGroupId, localSeen);
      }
    }

    // Win-by rule resolution.
    const rawWinById = asNonEmptyString(rawStage['winByRuleId']) ?? BUILTIN_WIN_BY_RULE_ID;
    let winByRuleId = rawWinById.slice(0, 128);
    if (winByRuleId !== BUILTIN_WIN_BY_RULE_ID && options.resolveWinByRule) {
      const resolved = options.resolveWinByRule(winByRuleId);
      if (resolved) {
        if (!seenWinByRuleIds.has(resolved.id)) {
          seenWinByRuleIds.add(resolved.id);
          winByRules.push(resolved);
        }
      } else {
        notes.push(
          `Stage "${stageName}": Win-by rule "${winByRuleId}" is not installed locally; reset to Higher Score.`,
        );
        winByRuleId = BUILTIN_WIN_BY_RULE_ID;
      }
    }

    // Mappool slots.
    const rawSlots = Array.isArray(rawStage['slots']) ? rawStage['slots'] : [];
    const seenBeatmapIds = new Set<number>();
    const migratedSlots: MappoolSlot[] = [];
    const oldLabels: Array<string | null> = [];
    for (const s of rawSlots) {
      if (!isRecord(s)) continue;
      const beatmapId = asPositiveInt(s['beatmapId']);
      if (beatmapId === null) continue;
      if (seenBeatmapIds.has(beatmapId)) {
        notes.push(`Stage "${stageName}": skipped duplicate beatmap ${beatmapId}.`);
        continue;
      }
      seenBeatmapIds.add(beatmapId);
      const category = normalizeCategory(s['category'], s['label'], notes, stageName, beatmapId);
      const rulesetId =
        typeof s['rulesetId'] === 'number' &&
        Number.isInteger(s['rulesetId']) &&
        s['rulesetId'] >= 0 &&
        s['rulesetId'] <= 3
          ? s['rulesetId']
          : null;
      const requiredMods = asStringArray(s['requiredMods']).map((m) => m.slice(0, 16));

      let beatmap: MappoolSlot['beatmap'] = null;
      if (isRecord(s['beatmap'])) {
        const bm = s['beatmap'];
        const bmMode = typeof bm['mode'] === 'string' && bm['mode'].length > 0 ? bm['mode'] : undefined;
        const rawCover = typeof bm['coverUrl'] === 'string' ? bm['coverUrl'].trim() : '';
        const keepCover =
          rawCover.length > 0 &&
          (options.preserveLocalCoverUrls || !rawCover.startsWith('osmaref-cover:'));
        beatmap = {
          title: typeof bm['title'] === 'string' ? bm['title'] : '',
          artist: typeof bm['artist'] === 'string' ? bm['artist'] : '',
          mapper: typeof bm['mapper'] === 'string' ? bm['mapper'] : '',
          difficultyName: typeof bm['difficultyName'] === 'string' ? bm['difficultyName'] : '',
          ...(bmMode !== undefined ? { mode: bmMode } : {}),
          beatmapsetId: asPositiveInt(bm['beatmapsetId']),
          ...(keepCover ? { coverUrl: rawCover.slice(0, 500) } : {}),
        };
      }

      if (typedPlatform === 'stable') {
        migratedSlots.push({
          category,
          beatmapId,
          rulesetId,
          requiredMods,
          beatmap,
          freemod: Boolean(s['freemod']),
        });
      } else {
        const freestyle = Boolean(s['freestyle']);
        const rawAllowedMods = asStringArray(s['allowedMods']).map((m) => m.slice(0, 16));
        if (freestyle && rawAllowedMods.length > 0) {
          notes.push(
            `Stage "${stageName}" beatmap ${beatmapId}: cleared allowedMods because freestyle is enabled.`,
          );
        }
        migratedSlots.push({
          category,
          beatmapId,
          rulesetId,
          requiredMods,
          beatmap,
          allowedMods: freestyle ? [] : rawAllowedMods,
          freestyle,
        });
      }
      oldLabels.push(asNonEmptyString(s['label']));
    }

    const slotLabelMap = new Map<string, string>();
    const derivedLabels = computeSlotLabels(migratedSlots);
    for (let index = 0; index < derivedLabels.length; index += 1) {
      const oldLabel = oldLabels[index];
      const newLabel = derivedLabels[index]!;
      if (oldLabel && oldLabel !== newLabel) {
        slotLabelMap.set(oldLabel, newLabel);
      }
    }

    // Matches (inspect types before deciding nullable flow).
    const rawMatches = Array.isArray(rawStage['matches']) ? rawStage['matches'] : [];
    const hasMatchFixture = rawMatches.some((m) => isRecord(m) && m['type'] === 'match');

    // Flow
    const phaseIdToStepId = new Map<string, string>();
    const triggerIdToIndex = new Map<string, string>();
    const rawFlow = isRecord(rawStage['flow']) ? rawStage['flow'] : null;
    const rawPhases = rawFlow && Array.isArray(rawFlow['phases']) ? rawFlow['phases'] : [];
    const rawTriggers = rawFlow && Array.isArray(rawFlow['triggers']) ? rawFlow['triggers'] : [];

    const phases: FlowPhase[] = [];
    let totalPicks = 0;
    for (const p of rawPhases) {
      if (!isRecord(p)) continue;
      const action: FlowAction = VALID_FLOW_ACTIONS.has(p['action'] as FlowAction)
        ? (p['action'] as FlowAction)
        : 'pick';
      let countPerTeam = Math.max(1, Math.min(15, asPositiveInt(p['countPerTeam']) ?? 1));
      const oldPhaseId = asNonEmptyString(p['id']);
      if (action === 'pick') {
        const remaining = 15 - totalPicks;
        if (remaining <= 0) {
          notes.push(
            `Stage "${stageName}": dropped extra pick phase because total picks per team cannot exceed 15.`,
          );
          continue;
        }
        if (countPerTeam > remaining) {
          notes.push(
            `Stage "${stageName}": clamped pick phase countPerTeam from ${countPerTeam} to ${remaining}.`,
          );
          countPerTeam = remaining;
        }
        totalPicks += countPerTeam;
      }
      const rawOrder = p['phaseOrder'] ?? p['order'];
      const order: FlowPhaseOrder = VALID_FLOW_ORDERS.has(rawOrder as FlowPhaseOrder)
        ? (rawOrder as FlowPhaseOrder)
        : 'abab';
      const index = phases.length;
      phases.push({ action, countPerTeam, order });
      if (oldPhaseId) phaseIdToStepId.set(oldPhaseId, `phase:${index}`);
    }

    const triggers: FlowTrigger[] = [];
    for (const t of rawTriggers) {
      if (!isRecord(t)) continue;
      const index = triggers.length;
      triggers.push(migrateTrigger(t));
      const oldTriggerId = asNonEmptyString(t['id']);
      if (oldTriggerId) triggerIdToIndex.set(oldTriggerId, String(index));
    }

    let flow: MatchFlow | null;
    const hasPick = phases.some((phase) => phase.action === 'pick');
    if (hasPick) {
      flow = { phases, triggers };
    } else if (!hasMatchFixture) {
      flow = null;
    } else {
      const rawBestOf = asPositiveInt(rawStage['bestOf']) ?? 3;
      const picks = Math.max(1, Math.min(15, Math.floor((rawBestOf - 1) / 2)));
      phases.push({ action: 'pick', countPerTeam: picks, order: 'abab' });
      notes.push(
        `Stage "${stageName}": added missing pick phase (${picks} per team) derived from bestOf ${rawBestOf}.`,
      );
      flow = { phases, triggers };
    }

    if (flow) {
      const derivedBestOf = deriveBestOf(flow);
      flow.triggers.forEach((trigger, index) => {
        if (trigger.threshold > derivedBestOf) {
          notes.push(
            `Stage "${stageName}" trigger #${index + 1}: clamped threshold from ${trigger.threshold} to derived bestOf ${derivedBestOf}.`,
          );
          trigger.threshold = derivedBestOf;
        }
      });
    }

    const stageContext: V7StageMigrationContext = {
      phaseIdToStepId,
      triggerIdToIndex,
      slotLabelMap,
    };

    // Matches
    const matches: Stage['matches'] = [];
    for (const m of rawMatches) {
      if (!isRecord(m)) continue;
      const oldId = asNonEmptyString(m['id']) ?? '';
      const mappedFromExisting = oldId ? options.existingMatchIdMap?.get(oldId) : undefined;
      let newId: string;
      if (mappedFromExisting && MATCH_ID_PATTERN.test(mappedFromExisting) && !usedMatchIds.has(mappedFromExisting)) {
        newId = mappedFromExisting;
      } else if (MATCH_ID_PATTERN.test(oldId) && !usedMatchIds.has(oldId)) {
        newId = oldId;
      } else {
        newId = createMatchId(usedMatchIds);
      }
      usedMatchIds.add(newId);
      if (oldId) {
        context.matchIdMap.set(oldId, newId);
        context.stageByOldMatchId.set(oldId, stageContext);
      }

      const rawGroupId =
        typeof m['groupId'] === 'string'
          ? m['groupId']
          : typeof m['groupId'] === 'number'
            ? String(m['groupId'])
            : null;
      let groupId =
        stageType === 'group' && rawGroupId !== null ? (groupIdMap.get(rawGroupId) ?? null) : null;

      const refereeIds: number[] = [];
      const seenRefs = new Set<number>();
      if (Array.isArray(m['refereeIds'])) {
        for (const id of m['refereeIds']) {
          const valid = asPositiveInt(id);
          if (valid === null) continue;
          if (seenRefs.has(valid)) {
            notes.push(`Stage "${stageName}" match "${oldId || newId}": skipped duplicate referee ${valid}.`);
            continue;
          }
          seenRefs.add(valid);
          refereeIds.push(valid);
        }
      }
      const scheduledAt = asUtcTimestamp(m['scheduledAt'], now);
      const external = migrateExternal(m['source']);
      const rawResult = isRecord(m['result']) ? m['result'] : {};
      const { roomIds, activeRoomId } = normalizeRoomLinks(
        rawResult['roomIds'],
        rawResult['activeRoomId'],
      );
      const rawBeatmaps = Array.isArray(rawResult['beatmaps']) ? rawResult['beatmaps'] : [];
      const remapSlotLabel = (rawLabel: unknown): string => {
        const label = typeof rawLabel === 'string' ? rawLabel : '';
        const mapped = slotLabelMap.get(label) ?? label;
        return mapped.slice(0, 16);
      };

      if (m['type'] === 'lobby') {
        const teamIds: number[] = [];
        const seenLobbyTeams = new Set<number>();
        if (Array.isArray(m['teamIds'])) {
          for (const tid of m['teamIds']) {
            if (typeof tid !== 'number' || !Number.isInteger(tid) || !validTeamIds.has(tid)) {
              continue;
            }
            if (seenLobbyTeams.has(tid)) {
              notes.push(`Stage "${stageName}" lobby "${oldId || newId}": skipped duplicate team ${tid}.`);
              continue;
            }
            seenLobbyTeams.add(tid);
            teamIds.push(tid);
          }
        }
        if (teamIds.length === 0) {
          notes.push(`Stage "${stageName}": skipped lobby "${oldId || newId}" with no valid teams.`);
          continue;
        }
        if (groupId !== null) {
          const groupMembers = groupTeamSets.get(groupId);
          if (!groupMembers || teamIds.some((tid) => !groupMembers.has(tid))) {
            notes.push(
              `Stage "${stageName}" lobby "${oldId || newId}": cleared groupId ${groupId} because not all teams belong to that group.`,
            );
            groupId = null;
          }
        }
        const roomMode = normalizeRoomMode(
          typedPlatform,
          (asNonEmptyString(m['roomMode']) as MatchType | null) ?? 'head_to_head',
        );
        const beatmaps = rawBeatmaps.filter(isRecord).map((bm) => ({
          slotLabel: remapSlotLabel(bm['slotLabel']),
          beatmapId: asPositiveInt(bm['beatmapId']),
          scores: migrateScores(bm['scores']),
        }));
        matches.push({
          type: 'lobby',
          id: newId,
          groupId,
          refereeIds,
          scheduledAt,
          teamIds,
          roomMode,
          result: { roomIds, activeRoomId, beatmaps },
          ...(external ? { external } : {}),
        });
      } else {
        const teamRedId = asNonNegativeInt(m['teamRedId']);
        const teamBlueId = asNonNegativeInt(m['teamBlueId']);
        if (
          teamRedId === null ||
          teamBlueId === null ||
          !validTeamIds.has(teamRedId) ||
          !validTeamIds.has(teamBlueId)
        ) {
          notes.push(`Stage "${stageName}": skipped match "${oldId || newId}" with invalid team reference.`);
          continue;
        }
        if (teamRedId === teamBlueId) {
          notes.push(
            `Stage "${stageName}": skipped match "${oldId || newId}" with identical red and blue teams.`,
          );
          continue;
        }
        if (groupId !== null) {
          const groupMembers = groupTeamSets.get(groupId);
          if (!groupMembers || !groupMembers.has(teamRedId) || !groupMembers.has(teamBlueId)) {
            notes.push(
              `Stage "${stageName}" match "${oldId || newId}": cleared groupId ${groupId} because not all teams belong to that group.`,
            );
            groupId = null;
          }
        }
        const roomMode = normalizeRoomMode(
          typedPlatform,
          (asNonEmptyString(m['roomMode']) as MatchType | null) ?? 'team_versus',
        );
        const beatmaps = rawBeatmaps.filter(isRecord).map((bm) => ({
          slotLabel: remapSlotLabel(bm['slotLabel']),
          beatmapId: asPositiveInt(bm['beatmapId']),
          winner: mapBeatmapWinner(bm['winner']),
          scores: migrateScores(bm['scores']),
        }));
        matches.push({
          type: 'match',
          id: newId,
          groupId,
          refereeIds,
          scheduledAt,
          teamRedId,
          teamBlueId,
          roomMode,
          result: {
            scoreRed: asNonNegativeInt(rawResult['scoreRed']) ?? 0,
            scoreBlue: asNonNegativeInt(rawResult['scoreBlue']) ?? 0,
            roomIds,
            activeRoomId,
            beatmaps,
          },
          ...(external ? { external } : {}),
        });
      }
    }

    const rawWinCondition = rawStage['winCondition'];
    const winCondition: RoomWinCondition = VALID_WIN_CONDITIONS.has(
      rawWinCondition as RoomWinCondition,
    )
      ? (rawWinCondition as RoomWinCondition)
      : 'score_v2';

    if (stageType === 'group') {
      stages.push({
        type: 'group',
        name: stageName,
        groups,
        ...(typedPlatform === 'stable' ? { winCondition } : {}),
        winByRuleId,
        slots: migratedSlots,
        flow,
        matches,
      });
    } else {
      stages.push({
        type: 'knockout',
        name: stageName,
        ...(typedPlatform === 'stable' ? { winCondition } : {}),
        winByRuleId,
        slots: migratedSlots,
        flow,
        matches,
      });
    }
  }

  // Automation & webhooks pass straight through to TournamentSchema validation.
  const automation = isRecord(raw['automation']) ? raw['automation'] : emptyAutomationMessages();
  const webhooks = Array.isArray(raw['webhooks']) ? raw['webhooks'] : [];

  const candidate = {
    version: TOURNAMENT_SCHEMA_VERSION,
    id: asNonEmptyString(raw['id']) ?? createTournamentId(),
    name: name.slice(0, 120),
    abbreviation: abbreviation.toUpperCase().slice(0, 10),
    platform: typedPlatform,
    mode: typedMode,
    teamSize,
    sync: migrateSync(raw['source']),
    teams,
    stages,
    automation,
    webhooks,
    revision: asPositiveInt(raw['revision']) ?? 1,
    createdAt: asTimestamp(raw['createdAt'], now),
    updatedAt: asTimestamp(raw['updatedAt'], now),
  };

  const tournament = TournamentSchema.parse(candidate);
  return { tournament, winByRules, notes, context };
}

/**
 * Migrates a stored `MatchSession` JSON record produced by a v6 store (referencing
 * v7 tournaments) so it validates cleanly under v10 schemas.
 */
export function migrateV7SessionToV10(
  rawSession: unknown,
  tournamentContexts: ReadonlyMap<string, V7TournamentMigrationContext>,
): { data: unknown; changed: boolean } {
  if (!isRecord(rawSession)) return { data: rawSession, changed: false };
  const session = structuredClone(rawSession);
  let changed = false;

  const tournamentId = typeof session['tournamentId'] === 'string' ? session['tournamentId'] : '';
  const oldMatchId = typeof session['matchId'] === 'string' ? session['matchId'] : '';
  const tournamentCtx = tournamentContexts.get(tournamentId);
  let snapshotCtx: V7TournamentMigrationContext | undefined;

  // 1. Migrate embedded configSnapshot if it is still v7.
  if (isV7TournamentInput(session['configSnapshot'])) {
    const migratedSnapshot = migrateV7TournamentToV10(session['configSnapshot'], {
      preserveLocalCoverUrls: true,
      existingMatchIdMap: tournamentCtx?.matchIdMap,
    });
    session['configSnapshot'] = migratedSnapshot.tournament;
    snapshotCtx = migratedSnapshot.context;
    changed = true;
  }

  // 2. Remap matchId: prefer the parent tournament map, fall back to snapshot map.
  const mappedMatchId =
    tournamentCtx?.matchIdMap.get(oldMatchId) ?? snapshotCtx?.matchIdMap.get(oldMatchId);
  if (mappedMatchId && mappedMatchId !== oldMatchId) {
    session['matchId'] = mappedMatchId;
    changed = true;
  }

  // Stage queue/triggers/slotLabels correspond to the frozen configSnapshot first.
  const stageCtx =
    snapshotCtx?.stageByOldMatchId.get(oldMatchId) ??
    tournamentCtx?.stageByOldMatchId.get(oldMatchId);

  // 3. Migrate flowTriggers (remove id, team_one/two -> red/blue, null repeatEvery -> 0).
  const sessionTriggerIdToIndex = new Map<string, string>();
  if (Array.isArray(session['flowTriggers'])) {
    const nextTriggers: FlowTrigger[] = [];
    for (const entry of session['flowTriggers']) {
      if (!isRecord(entry)) {
        changed = true;
        continue;
      }
      const nextIndex = nextTriggers.length;
      const oldId = asNonEmptyString(entry['id']);
      if (oldId) sessionTriggerIdToIndex.set(oldId, String(nextIndex));
      const migrated = migrateTrigger(entry);
      nextTriggers.push(migrated);
      if (
        oldId !== null ||
        entry['subject'] !== migrated.subject ||
        entry['repeatEvery'] !== migrated.repeatEvery
      ) {
        changed = true;
      }
    }
    session['flowTriggers'] = nextTriggers;
  }

  const resolveTriggerIndex = (oldId: string): string | undefined =>
    sessionTriggerIdToIndex.get(oldId) ?? stageCtx?.triggerIdToIndex.get(oldId);

  // 4. Remap triggerCounts keys from trigger id -> array index string.
  if (isRecord(session['triggerCounts'])) {
    const nextCounts: Record<string, number> = {};
    let countsChanged = false;
    for (const [key, value] of Object.entries(session['triggerCounts'])) {
      const count = asNonNegativeInt(value);
      if (count === null) continue;
      const mappedKey = resolveTriggerIndex(key) ?? key;
      if (mappedKey !== key) countsChanged = true;
      nextCounts[mappedKey] = count;
    }
    if (countsChanged) {
      session['triggerCounts'] = nextCounts;
      changed = true;
    }
  }

  // 5. Remap queue[].stepId for phase ids and trigger ids.
  if (Array.isArray(session['queue'])) {
    for (const item of session['queue']) {
      if (!isRecord(item) || typeof item['stepId'] !== 'string') continue;
      const stepId = item['stepId'];
      const mappedPhase = stageCtx?.phaseIdToStepId.get(stepId);
      if (mappedPhase && mappedPhase !== stepId) {
        item['stepId'] = mappedPhase;
        changed = true;
        continue;
      }
      if (stepId.startsWith('trigger:')) {
        const suffix = stepId.slice('trigger:'.length);
        const mappedTrigger = resolveTriggerIndex(suffix);
        if (mappedTrigger && `trigger:${mappedTrigger}` !== stepId) {
          item['stepId'] = `trigger:${mappedTrigger}`;
          changed = true;
        }
      }
    }
  }

  // 6. Remap slot labels only when the derived label changed (e.g. single NM1 -> NM).
  const slotLabelMap = stageCtx?.slotLabelMap;
  if (slotLabelMap && slotLabelMap.size > 0) {
    if (typeof session['currentSlotLabel'] === 'string') {
      const mapped = slotLabelMap.get(session['currentSlotLabel']);
      if (mapped) {
        session['currentSlotLabel'] = mapped;
        changed = true;
      }
    }
    if (Array.isArray(session['actions'])) {
      for (const action of session['actions']) {
        if (!isRecord(action) || typeof action['slotLabel'] !== 'string') continue;
        const mapped = slotLabelMap.get(action['slotLabel']);
        if (mapped) {
          action['slotLabel'] = mapped;
          changed = true;
        }
      }
    }
    if (Array.isArray(session['results'])) {
      for (const result of session['results']) {
        if (!isRecord(result) || typeof result['slotLabel'] !== 'string') continue;
        const mapped = slotLabelMap.get(result['slotLabel']);
        if (mapped) {
          result['slotLabel'] = mapped;
          changed = true;
        }
      }
    }
  }

  return { data: changed ? session : rawSession, changed };
}
