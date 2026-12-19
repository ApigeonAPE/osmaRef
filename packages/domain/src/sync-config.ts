import {
  MatchSessionSchema,
  deriveBestOf,
  findStageForMatch,
  isRoomOpen,
  matchSessionName,
  matchTeamIds,
  stageWinCondition,
  type FlowPhase,
  type Match,
  type MatchSession,
  type PendingAction,
  type Platform,
  type Stage,
  type TeamSide,
  type Tournament,
  type TournamentMode,
  type WinByRuleSnapshot,
} from '@osmaref/contracts';
import { buildActionQueue, oppositeSide, phaseFirstSide } from './flow';
import { DomainError, resolveOutcome } from './reducer';

export type ConfigChangeSection =
  | 'tournament'
  | 'teams'
  | 'mappool'
  | 'flow'
  | 'winBy'
  | 'automation'
  | 'match';

export interface SessionConfigDiff {
  hasChanges: boolean;
  changedSections: ConfigChangeSection[];
  blockingReasons: string[];
}

const MODE_RULESETS: Record<Exclude<TournamentMode, 'multi'>, number> = {
  osu: 0,
  taiko: 1,
  catch: 2,
  mania: 3,
};

function resolveTournamentRuleset(
  mode: TournamentMode,
  slots: { rulesetId: number | null }[],
): number {
  if (mode !== 'multi') return MODE_RULESETS[mode];
  const explicit = slots.find((slot) => slot.rulesetId !== null)?.rulesetId;
  return explicit ?? 0;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
    const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
      if (!deepEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return false;
}

function relevantTeams(tournament: Tournament, match: Match) {
  const ids = matchTeamIds(match);
  return ids.map((id) => tournament.teams.find((team) => team.id === id) ?? { id, missing: true });
}

function isTriggerAction(action: PendingAction, session: MatchSession): boolean {
  return Boolean(action.grantedByResultId || action.id.startsWith(`${session.id}:trigger:`));
}

function triggerIdOf(action: PendingAction): string | null {
  return action.stepId.startsWith('trigger:') ? action.stepId.slice('trigger:'.length) : null;
}

function collectFirstSides(session: MatchSession): Map<string, TeamSide> {
  const result = new Map<string, TeamSide>();
  for (const action of session.queue) {
    if (result.has(action.stepId)) continue;
    const first = phaseFirstSide(action, session);
    if (first) result.set(action.stepId, first);
  }
  return result;
}

function applyFirstSides(
  queue: PendingAction[],
  firstByStep: Map<string, TeamSide>,
): { queue: PendingAction[]; allMapped: boolean } {
  let allMapped = true;
  const next = queue.map((action) => {
    const first = firstByStep.get(action.stepId);
    if (!first) {
      allMapped = false;
      return action;
    }
    return first === 'team_two' ? { ...action, side: oppositeSide(action.side) } : action;
  });
  return { queue: next, allMapped };
}

/**
 * Compares an open session's frozen configuration against the latest stored
 * tournament, ignoring match results and unrelated matches/stages.
 */
export function diffSessionConfig(
  session: MatchSession,
  tournament: Tournament,
): SessionConfigDiff {
  const stage = findStageForMatch(tournament, session.matchId);
  const match = stage?.matches.find((entry) => entry.id === session.matchId);
  if (!stage || !match) {
    return { hasChanges: false, changedSections: [], blockingReasons: ['match not found'] };
  }

  const blockingReasons: string[] = [];
  const expectedPlatform = session.transport === 'referee_hub' ? 'lazer' : 'stable';
  if (tournament.platform !== expectedPlatform) {
    blockingReasons.push('platform cannot be changed for an open room');
  }
  if (match.type !== session.matchKind) {
    blockingReasons.push('match type cannot be changed for an open room');
  }
  if (match.type === 'match' && !stage.flow) {
    blockingReasons.push('match stage requires a flow');
  }
  if (
    match.type === 'match' &&
    (String(match.teamRedId) !== session.teamOneId || String(match.teamBlueId) !== session.teamTwoId) &&
    (session.actions.length > 0 || session.results.length > 0)
  ) {
    blockingReasons.push('teams cannot be changed after the match has started');
  }

  const snapshot = session.configSnapshot;
  const prevStage = snapshot ? findStageForMatch(snapshot, session.matchId) : undefined;
  const prevMatch = prevStage?.matches.find((entry) => entry.id === session.matchId);

  if (!snapshot || !prevStage || !prevMatch) {
    return {
      hasChanges: blockingReasons.length === 0,
      changedSections:
        blockingReasons.length === 0
          ? ['tournament', 'teams', 'mappool', 'flow', 'winBy', 'automation', 'match']
          : [],
      blockingReasons,
    };
  }

  const changedSections: ConfigChangeSection[] = [];

  if (
    snapshot.name !== tournament.name ||
    snapshot.abbreviation !== tournament.abbreviation ||
    snapshot.mode !== tournament.mode ||
    snapshot.teamSize !== tournament.teamSize
  ) {
    changedSections.push('tournament');
  }

  const prevTeamIds = matchTeamIds(prevMatch);
  const nextTeamIds = matchTeamIds(match);
  if (
    !deepEqual(prevTeamIds, nextTeamIds) ||
    !deepEqual(relevantTeams(snapshot, prevMatch), relevantTeams(tournament, match))
  ) {
    changedSections.push('teams');
  }

  const normalizeSlots = (slots: Stage['slots'], platform: Platform) =>
    slots.map((slot) =>
      platform === 'stable'
        ? {
            category: slot.category,
            beatmapId: slot.beatmapId,
            rulesetId: slot.rulesetId,
            requiredMods: slot.requiredMods,
            beatmap: slot.beatmap,
            freemod: Boolean(slot.freemod),
          }
        : {
            category: slot.category,
            beatmapId: slot.beatmapId,
            rulesetId: slot.rulesetId,
            requiredMods: slot.requiredMods,
            beatmap: slot.beatmap,
            allowedMods: slot.allowedMods ?? [],
            freestyle: Boolean(slot.freestyle),
          },
    );
  if (!deepEqual(normalizeSlots(prevStage.slots, snapshot.platform), normalizeSlots(stage.slots, tournament.platform))) {
    changedSections.push('mappool');
  }

  if (
    match.type === 'match' &&
    (session.bestOf !== deriveBestOf(stage.flow) ||
      !deepEqual(prevStage.flow?.phases ?? [], stage.flow?.phases ?? []) ||
      !deepEqual(session.flowTriggers, stage.flow?.triggers ?? []))
  ) {
    changedSections.push('flow');
  }

  if (
    match.type === 'match' &&
    (prevStage.winByRuleId !== stage.winByRuleId ||
      (session.winBy !== null && session.winBy.ruleId !== stage.winByRuleId))
  ) {
    changedSections.push('winBy');
  }

  if (
    !deepEqual(snapshot.automation, tournament.automation) ||
    !deepEqual(snapshot.webhooks, tournament.webhooks)
  ) {
    changedSections.push('automation');
  }

  if (
    prevStage.name !== stage.name ||
    stageWinCondition(snapshot.platform, prevStage) !== stageWinCondition(tournament.platform, stage) ||
    prevMatch.roomMode !== match.roomMode ||
    prevMatch.groupId !== match.groupId ||
    prevMatch.scheduledAt !== match.scheduledAt ||
    !deepEqual(prevMatch.refereeIds, match.refereeIds)
  ) {
    changedSections.push('match');
  }

  return {
    hasChanges: changedSections.length > 0,
    changedSections,
    blockingReasons,
  };
}

/**
 * Merges the latest tournament configuration into an open session without
 * discarding its actions, scores, or room progress.
 */
export function syncSessionConfig(
  session: MatchSession,
  tournament: Tournament,
  winBy: WinByRuleSnapshot | null,
  at: string,
): MatchSession {
  if (!isRoomOpen(session)) {
    throw new DomainError(
      'SESSION_NOT_ACTIVE',
      `cannot sync configuration for a ${session.closedAt !== null ? 'closed' : session.status} session`,
    );
  }

  const stage: Stage | undefined = findStageForMatch(tournament, session.matchId);
  const match: Match | undefined = stage?.matches.find((entry) => entry.id === session.matchId);
  if (!stage || !match) {
    throw new Error('match not found');
  }

  const diff = diffSessionConfig(session, tournament);
  if (diff.blockingReasons.length > 0) {
    throw new Error(diff.blockingReasons[0]!);
  }

  const nextSnapshot = structuredClone(tournament);
  const prevStage = session.configSnapshot
    ? findStageForMatch(session.configSnapshot, session.matchId)
    : undefined;

  const teamIds = matchTeamIds(match);
  const participantIds = teamIds.map(String);
  const teamOneId = String(teamIds[0] ?? 0);
  const teamTwoId = String(teamIds[1] ?? 0);
  const teamsChanged =
    match.type === 'match' &&
    (teamOneId !== session.teamOneId || teamTwoId !== session.teamTwoId);

  const next: MatchSession = {
    ...session,
    tournamentRevision: nextSnapshot.revision,
    matchName: matchSessionName(nextSnapshot, stage, match),
    participantIds,
    teamOneId,
    teamTwoId,
    configSnapshot: nextSnapshot,
    winBy,
    rulesetId: resolveTournamentRuleset(nextSnapshot.mode, stage.slots),
    matchType: match.roomMode,
    bestOf: match.type === 'lobby' ? 1 : deriveBestOf(stage.flow),
    updatedAt: at,
  };

  if (match.type !== 'match') {
    return MatchSessionSchema.parse(next);
  }
  if (!stage.flow) {
    throw new Error('match stage requires a flow');
  }

  const nextTriggers = stage.flow.triggers;
  const triggerMap = new Map<string, string>();
  const usedNewIndices = new Set<number>();
  session.flowTriggers.forEach((oldTrigger, oldIndex) => {
    const newIndex = nextTriggers.findIndex(
      (candidate, index) => !usedNewIndices.has(index) && deepEqual(candidate, oldTrigger),
    );
    if (newIndex >= 0) {
      usedNewIndices.add(newIndex);
      triggerMap.set(String(oldIndex), String(newIndex));
    }
  });
  next.flowTriggers = structuredClone(nextTriggers);
  const nextTriggerCounts: Record<string, number> = {};
  for (const [oldKey, count] of Object.entries(session.triggerCounts)) {
    const newKey = triggerMap.get(oldKey);
    if (newKey !== undefined) nextTriggerCounts[newKey] = count;
  }
  next.triggerCounts = nextTriggerCounts;

  const phasesChanged = !prevStage?.flow || !deepEqual(prevStage.flow.phases, stage.flow.phases);
  const hasProgress = session.actions.length > 0 || session.cursor > 0;

  if (!hasProgress) {
    if (teamsChanged || phasesChanged) {
      const fresh = buildActionQueue(stage.flow, teamOneId, teamTwoId);
      if (!teamsChanged && session.firstTeamsSet) {
        const oldFirst = remapPhaseFirstSides(
          collectFirstSides(session),
          buildPhaseStepMap(prevStage?.flow?.phases ?? [], stage.flow.phases),
        );
        const mapped = applyFirstSides(fresh, oldFirst);
        next.queue = mapped.queue;
        next.firstTeamsSet = mapped.allMapped;
      } else {
        next.queue = fresh;
        next.firstTeamsSet = teamsChanged ? false : session.firstTeamsSet;
      }
    }
  } else {
    const remapConsumedTrigger = (action: PendingAction): PendingAction => {
      if (!isTriggerAction(action, session)) return action;
      const oldKey = triggerIdOf(action);
      if (oldKey === null) return action;
      const newKey = triggerMap.get(oldKey);
      if (newKey !== undefined) {
        return {
          ...action,
          stepId: `trigger:${newKey}`,
          id: action.id.replace(`:trigger:${oldKey}:`, `:trigger:${newKey}:`),
        };
      }
      return {
        ...action,
        stepId: `trigger_removed:${oldKey}`,
        id: action.id.replace(`:trigger:${oldKey}:`, `:trigger_removed:${oldKey}:`),
      };
    };
    const consumed = session.queue.slice(0, session.cursor).map(remapConsumedTrigger);
    const pendingTriggers = session.queue.slice(session.cursor).flatMap((action) => {
      if (!isTriggerAction(action, session)) return [];
      const oldKey = triggerIdOf(action);
      if (oldKey === null) return [];
      const newKey = triggerMap.get(oldKey);
      if (newKey === undefined) return [];
      return [{
        ...action,
        stepId: `trigger:${newKey}`,
        id: action.id.replace(`:trigger:${oldKey}:`, `:trigger:${newKey}:`),
      }];
    });

    if (!phasesChanged) {
      const remaining = session.queue.slice(session.cursor).flatMap((action) => {
        if (!isTriggerAction(action, session)) return [action];
        const oldKey = triggerIdOf(action);
        if (oldKey === null) return [];
        const newKey = triggerMap.get(oldKey);
        if (newKey === undefined) return [];
        return [{
          ...action,
          stepId: `trigger:${newKey}`,
          id: action.id.replace(`:trigger:${oldKey}:`, `:trigger:${newKey}:`),
        }];
      });
      next.queue = [...consumed, ...remaining];
    } else {
      const phaseStepMap = buildPhaseStepMap(prevStage?.flow?.phases ?? [], stage.flow.phases);
      const oldFirst = remapPhaseFirstSides(collectFirstSides(session), phaseStepMap);
      const fresh = buildActionQueue(stage.flow, teamOneId, teamTwoId);
      const aligned = applyFirstSides(fresh, oldFirst);

      const consumedCounts = new Map<string, number>();
      for (const action of consumed) {
        if (isTriggerAction(action, session) || action.stepId.startsWith('trigger_removed:')) continue;
        const mappedStepId = phaseStepMap.get(action.stepId) ?? action.stepId;
        const key = `${mappedStepId}:${action.kind}:${action.side}`;
        consumedCounts.set(key, (consumedCounts.get(key) ?? 0) + 1);
      }

      const remaining: PendingAction[] = [];
      let remainingAllMapped = true;
      for (const action of aligned.queue) {
        const key = `${action.stepId}:${action.kind}:${action.side}`;
        const used = consumedCounts.get(key) ?? 0;
        if (used > 0) {
          consumedCounts.set(key, used - 1);
          continue;
        }
        if (!oldFirst.has(action.stepId)) remainingAllMapped = false;
        remaining.push(action);
      }

      next.queue = [...consumed, ...pendingTriggers, ...remaining];
      next.firstTeamsSet = session.firstTeamsSet && remainingAllMapped;
    }
  }

  const resolved = resolveOutcome(next, false);
  if (session.status === 'finished' && resolved.status === 'active') {
    return MatchSessionSchema.parse({ ...resolved, committedAt: null });
  }
  return resolved;
}

function buildPhaseStepMap(
  prevPhases: readonly FlowPhase[],
  nextPhases: readonly FlowPhase[],
): Map<string, string> {
  const map = new Map<string, string>();
  if (prevPhases.length === 0 || nextPhases.length === 0) return map;
  // LCS alignment by phase action so inserting/removing a phase preserves mapping of existing ones.
  const m = prevPhases.length;
  const n = nextPhases.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (prevPhases[i]!.action === nextPhases[j]!.action) {
        dp[i]![j] = 1 + dp[i + 1]![j + 1]!;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (prevPhases[i]!.action === nextPhases[j]!.action) {
      map.set(`phase:${i}`, `phase:${j}`);
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return map;
}

function remapPhaseFirstSides(
  oldFirst: ReadonlyMap<string, TeamSide>,
  phaseStepMap: ReadonlyMap<string, string>,
): Map<string, TeamSide> {
  const mapped = new Map<string, TeamSide>();
  for (const [oldStepId, side] of oldFirst) {
    const nextStepId = phaseStepMap.get(oldStepId);
    if (nextStepId !== undefined) mapped.set(nextStepId, side);
  }
  return mapped;
}
