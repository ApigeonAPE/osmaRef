import {
  MatchSessionSchema,
  isRoomOpen,
  normalizeSlotLabel,
  requiredWins,
  type BeatmapResult,
  type CreateSessionInput,
  type MatchAction,
  type MatchFlow,
  type MatchSession,
  type PendingAction,
  type RoomPlayer,
} from '@osmaref/contracts';
import { buildActionQueue, oppositeSide, phaseFirstSide, sideOfTeam } from './flow';

export type DomainErrorCode =
  | 'SESSION_NOT_ACTIVE'
  | 'FLOW_COMPLETE'
  | 'EXPECTED_KIND'
  | 'EXPECTED_TEAM'
  | 'SLOT_ALREADY_USED'
  | 'SLOT_PROTECTED'
  | 'UNKNOWN_SLOT'
  | 'NO_ACTION_TO_UNDO'
  | 'RESULT_NOT_FOUND'
  | 'RESULT_REQUIRED';

export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

export function createSession(input: CreateSessionInput, flow: MatchFlow | null): MatchSession {
  const queue = buildActionQueue(flow, input.teamOneId, input.teamTwoId);
  const session: MatchSession = {
    id: input.id,
    tournamentId: input.tournamentId,
    matchId: input.matchId,
    tournamentRevision: input.tournamentRevision,
    matchName: input.matchName,
    matchKind: input.matchKind ?? 'match',
    participantIds: input.participantIds ?? [input.teamOneId, input.teamTwoId],
    teamOneId: input.teamOneId,
    teamTwoId: input.teamTwoId,
    configSnapshot: input.configSnapshot ?? null,
    winBy: input.winBy ?? null,
    rulesetId: input.rulesetId,
    matchType: input.matchType,
    transport: input.transport,
    status: 'active',
    phase: queue[0]?.kind ?? 'lobby',
    bestOf: input.bestOf,
    queue,
    flowTriggers: flow?.triggers ?? [],
    triggerCounts: {},
    cursor: 0,
    wins: { team_one: 0, team_two: 0 },
    firstTeamsSet: input.firstTeamsSet ?? false,
    actions: [],
    results: [],
    matchPlayers: [],
    currentSlotLabel: null,
    currentBeatmapId: null,
    roomId: null,
    roomName: null,
    chatOnly: false,
    needsReview: [],
    committedAt: null,
    closedAt: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
  return MatchSessionSchema.parse(session);
}

export interface ApplyActionInput {
  kind: 'protect' | 'ban' | 'pick';
  teamId: string;
  slotLabel: string;
  beatmapId: number | null;
  byUserId: number | null;
  at: string;
  /** Manual correction by the referee; skips expected-kind/team validation. */
  override?: boolean;
  note?: string;
}

export function applyAction(session: MatchSession, input: ApplyActionInput): MatchSession {
  if (session.status !== 'active' && session.status !== 'finished') {
    throw new DomainError('SESSION_NOT_ACTIVE', `session is ${session.status}`);
  }
  if (session.phase === 'playing' || session.currentSlotLabel !== null) {
    throw new DomainError(
      'RESULT_REQUIRED',
      `record a result for ${session.currentSlotLabel ?? 'the current pick'} before the next action`,
    );
  }
  const expected = session.queue[session.cursor] ?? null;
  if (!expected) {
    throw new DomainError('FLOW_COMPLETE', 'the flow has no remaining actions');
  }
  if (!input.override) {
    if (expected.kind !== input.kind) {
      throw new DomainError(
        'EXPECTED_KIND',
        `expected ${expected.kind}, received ${input.kind}`,
      );
    }
    const expectedTeamId = sideOfTeam(expected.side, session.teamOneId, session.teamTwoId);
    if (expectedTeamId !== input.teamId) {
      throw new DomainError(
        'EXPECTED_TEAM',
        `expected ${expectedTeamId} to ${expected.kind}, received ${input.teamId}`,
      );
    }
  } else if (input.teamId !== session.teamOneId && input.teamId !== session.teamTwoId) {
    throw new DomainError('EXPECTED_TEAM', `unknown team "${input.teamId}"`);
  }

  if (input.kind === 'protect') {
    if (usedSlotLabels(session).has(normalize(input.slotLabel))) {
      throw new DomainError('SLOT_ALREADY_USED', `slot ${input.slotLabel} has already been picked or banned`);
    }
    if (protectedSlotLabels(session).has(normalize(input.slotLabel))) {
      throw new DomainError('SLOT_ALREADY_USED', `slot ${input.slotLabel} is already protected`);
    }
  } else if (usedSlotLabels(session).has(normalize(input.slotLabel))) {
    throw new DomainError('SLOT_ALREADY_USED', `slot ${input.slotLabel} has already been used`);
  } else if (input.kind === 'ban' && protectedSlotLabels(session).has(normalize(input.slotLabel))) {
    throw new DomainError('SLOT_PROTECTED', `slot ${input.slotLabel} is protected and cannot be banned`);
  }

  const action: MatchAction = {
    id: `${session.id}:action:${session.actions.length + 1}`,
    kind: input.kind,
    teamId: input.teamId,
    slotLabel: input.slotLabel,
    beatmapId: input.beatmapId,
    byUserId: input.byUserId,
    at: input.at,
    ...(input.note ? { note: input.note } : {}),
  };

  const next: MatchSession = {
    ...session,
    actions: [...session.actions, action],
    cursor: Math.min(session.cursor + 1, session.queue.length),
    updatedAt: input.at,
  };

  if (input.kind === 'pick') {
    next.currentSlotLabel = input.slotLabel;
    next.currentBeatmapId = input.beatmapId;
    next.phase = 'playing';
  } else {
    next.phase = nextPhase(next);
  }

  return MatchSessionSchema.parse(next);
}

export function recordResult(
  session: MatchSession,
  result: BeatmapResult,
  at = result.recordedAt,
): MatchSession {
  if (session.status !== 'active' && session.status !== 'finished') {
    throw new DomainError('SESSION_NOT_ACTIVE', `session is ${session.status}`);
  }
  if (session.matchKind === 'lobby') {
    // A delayed result (mplink wait, reconnect) must not wipe a beatmap the
    // referee already selected for the next round.
    const keepsCurrent = Boolean(
      session.currentSlotLabel &&
        normalizeSlotLabel(session.currentSlotLabel) !== normalizeSlotLabel(result.slotLabel),
    );
    return MatchSessionSchema.parse({
      ...session,
      results: [...session.results, result],
      committedAt: null,
      updatedAt: at,
      phase: keepsCurrent ? session.phase : session.phase === 'playing' ? 'lobby' : session.phase,
      currentSlotLabel: keepsCurrent ? session.currentSlotLabel : null,
      currentBeatmapId: keepsCurrent ? session.currentBeatmapId : null,
    });
  }
  const keepsCurrent = Boolean(
    session.currentSlotLabel &&
      normalizeSlotLabel(session.currentSlotLabel) !== normalizeSlotLabel(result.slotLabel),
  );
  const next: MatchSession = {
    ...session,
    results: [...session.results, result],
    committedAt: null,
    updatedAt: at,
    wins: {
      team_one: session.wins.team_one + (result.winner === 'team_one' ? 1 : 0),
      team_two: session.wins.team_two + (result.winner === 'team_two' ? 1 : 0),
    },
    currentSlotLabel: keepsCurrent ? session.currentSlotLabel : null,
    currentBeatmapId: keepsCurrent ? session.currentBeatmapId : null,
    needsReview: result.needsReview
      ? [...new Set([...session.needsReview, `${result.slotLabel}: score needs review`])]
      : session.needsReview,
  };

  return resolveOutcome(next, true);
}

const INCOMPLETE_FLOW = 'flow ended before a team reached the required wins';

/** Decide the outcome from the score, even when the scheduled picks have run out. */
export function resolveOutcome(next: MatchSession, grantTriggers: boolean): MatchSession {
  const target = requiredWins(next.bestOf);
  next.needsReview = next.needsReview.filter((reason) => reason !== INCOMPLETE_FLOW);
  if (next.wins.team_one >= target || next.wins.team_two >= target) {
    next.status = 'finished';
    next.phase = 'finished';
  } else {
    next.status = 'active';
    if (grantTriggers) {
      const triggered = applyScoreTriggers(next);
      next.queue = triggered.queue;
      next.triggerCounts = triggered.counts;
    }
    next.phase = next.currentSlotLabel ? 'playing' : nextPhase(next);
    if (next.phase === 'review') next.needsReview.push(INCOMPLETE_FLOW);
  }
  return MatchSessionSchema.parse(next);
}

export function correctionConflictMessage(slotLabel: string): string {
  return `${slotLabel}: winner changed after subsequent actions. Please review the match.`;
}

/** Amend a result without replaying actions the referee has already taken. */
export function amendResult(
  session: MatchSession,
  resultId: string,
  result: BeatmapResult,
  at = result.recordedAt,
): MatchSession {
  const index = session.results.findIndex((entry) => entry.id === resultId);
  if (index < 0) {
    throw new DomainError('RESULT_NOT_FOUND', `result ${resultId} was not recorded`);
  }
  const previous = session.results[index]!;
  const results = session.results.map((entry, entryIndex) =>
    entryIndex === index ? result : entry,
  );

  // Lobby sessions do not track team wins or review flags.
  if (session.matchKind === 'lobby') {
    return MatchSessionSchema.parse({
      ...session,
      results,
      committedAt: null,
      updatedAt: at,
    });
  }

  const wins = {
    team_one: Math.max(
      0,
      session.wins.team_one -
        (previous.winner === 'team_one' ? 1 : 0) +
        (result.winner === 'team_one' ? 1 : 0),
    ),
    team_two: Math.max(
      0,
      session.wins.team_two -
        (previous.winner === 'team_two' ? 1 : 0) +
        (result.winner === 'team_two' ? 1 : 0),
    ),
  };

  let needsReview = session.needsReview.filter(
    (entry) => !entry.startsWith(`${previous.slotLabel}:`),
  );
  if (result.needsReview) {
    needsReview = [
      ...new Set([...needsReview, `${result.slotLabel}: score needs review`]),
    ];
  }

  // A correction can arrive after the referee synced the original result.
  const next = { ...session, results, wins, needsReview, committedAt: null, updatedAt: at };
  if (!isRoomOpen(session)) {
    return MatchSessionSchema.parse(next);
  }

  const winnerChanged = previous.winner !== result.winner;
  const lastAction = session.actions.at(-1);
  const hasLaterPlay =
    index < session.results.length - 1 ||
    session.currentSlotLabel !== null ||
    (lastAction && lastAction.kind !== 'pick');
  if (winnerChanged && hasLaterPlay) {
    next.needsReview = [
      ...new Set([...next.needsReview, correctionConflictMessage(result.slotLabel)]),
    ];
  } else if (winnerChanged) {
    const revoked = revokeResultTriggers(next, previous.id);
    next.queue = revoked.queue;
    next.triggerCounts = revoked.counts;
  }
  return resolveOutcome(next, winnerChanged && !hasLaterPlay);
}

export function undoLast(session: MatchSession, at: string): MatchSession {
  const last = session.actions[session.actions.length - 1];
  if (!last) {
    throw new DomainError('NO_ACTION_TO_UNDO', 'there is no action to undo');
  }

  let removedResultId: string | undefined;
  let results = session.results;
  const wins = { ...session.wins };
  let needsReview = [...session.needsReview];

  // A direct replay can have the same label as the previous, scored map.
  const isPendingPick =
    session.currentSlotLabel !== null &&
    normalize(session.currentSlotLabel) === normalize(last.slotLabel ?? '');
  if (last.kind === 'pick' && !isPendingPick) {
    const result = results[results.length - 1];
    if (result && normalize(result.slotLabel) === normalize(last.slotLabel ?? '')) {
      removedResultId = result.id;
      results = results.slice(0, -1);
      needsReview = needsReview.filter((entry) => !entry.startsWith(`${result.slotLabel}:`));
      // A manual adjustment may already have removed this win.
      if (result.winner) wins[result.winner] = Math.max(0, wins[result.winner] - 1);
    }
  }

  const status =
    session.status === 'closed' || session.status === 'aborted' || session.closedAt !== null
      ? session.status
      : 'active';
  const next: MatchSession = {
    ...session,
    actions: session.actions.slice(0, -1),
    cursor: last.direct ? session.cursor : Math.max(0, session.cursor - 1),
    results,
    wins,
    needsReview,
    status,
    currentSlotLabel: null,
    currentBeatmapId: null,
    updatedAt: at,
  };
  if (removedResultId) {
    const triggered = revokeResultTriggers(next, removedResultId);
    next.queue = triggered.queue;
    next.triggerCounts = triggered.counts;
  }
  if (status === 'active' && next.matchKind === 'match') return resolveOutcome(next, false);
  if (status === 'active') next.phase = next.matchKind === 'lobby' ? 'lobby' : nextPhase(next);
  return MatchSessionSchema.parse(next);
}

/**
 * Builds the extra actions granted by score triggers and records how many
 * times each trigger has fired.
 */
function applyScoreTriggers(session: MatchSession): {
  queue: PendingAction[];
  counts: Record<string, number>;
} {
  const queue = [...session.queue];
  const counts = { ...session.triggerCounts };
  const granted: PendingAction[] = [];

  session.flowTriggers.forEach((trigger, triggerIndex) => {
    const triggerKey = String(triggerIndex);
    const subjectSide = trigger.subject === 'red' ? 'team_one' : 'team_two';
    const score = session.wins[subjectSide];
    if (score < trigger.threshold) return;

    const desired = trigger.repeatEvery
      ? 1 + Math.floor((score - trigger.threshold) / trigger.repeatEvery)
      : 1;
    const fired = counts[triggerKey] ?? 0;
    if (desired <= fired) return;

    const side =
      trigger.grantTo === 'subject' ? subjectSide : oppositeSide(subjectSide);
    const lastResultId = session.results.at(-1)?.id;
    for (let round = fired; round < desired; round += 1) {
      for (let index = 1; index <= trigger.count; index += 1) {
        granted.push({
          id: `${session.id}:trigger:${triggerKey}:${round}:${index}`,
          stepId: `trigger:${triggerKey}`,
          ...(lastResultId ? { grantedByResultId: lastResultId } : {}),
          kind: trigger.action,
          side,
          index,
          count: trigger.count,
        });
      }
    }
    counts[triggerKey] = desired;
  });

  if (granted.length > 0) {
    queue.splice(session.cursor, 0, ...granted);
  }
  return { queue, counts };
}

/**
 * The queue retains consumed actions, so only remove pending grants. For older
 * sessions without result IDs, compare the grant round to the corrected score.
 */
function revokeResultTriggers(session: MatchSession, resultId: string) {
  const counts: Record<string, number> = {};
  const queue = session.queue.filter((entry, position) => {
    if (!entry.id.startsWith(`${session.id}:trigger:`)) return true;
    const triggerKey = entry.stepId.slice('trigger:'.length);
    const round = Number(entry.id.split(':').at(-2));
    if (position >= session.cursor) {
      if (entry.grantedByResultId === resultId) return false;
      if (!entry.grantedByResultId) {
        const triggerIndex = Number(triggerKey);
        const trigger = Number.isInteger(triggerIndex) ? session.flowTriggers[triggerIndex] : undefined;
        if (trigger) {
          const subjectSide = trigger.subject === 'red' ? 'team_one' : 'team_two';
          const threshold = trigger.threshold + round * trigger.repeatEvery;
          if (session.wins[subjectSide] < threshold) return false;
        }
      }
    }
    counts[triggerKey] = Math.max(counts[triggerKey] ?? 0, round + 1);
    return true;
  });
  return { queue, counts };
}

/** Manual score correction from the scoreboard (arrow keys/buttons). */
export function adjustWins(
  session: MatchSession,
  side: 'team_one' | 'team_two',
  delta: number,
  at: string,
): MatchSession {
  const wins = { ...session.wins };
  wins[side] = Math.max(0, Math.min(31, wins[side] + delta));
  const next = { ...session, wins, updatedAt: at };
  return session.matchKind === 'match' && isRoomOpen(session)
    ? resolveOutcome(next, false)
    : MatchSessionSchema.parse(next);
}

/** Reassign remaining phase actions without changing history or score grants. */
export function setFirstTeams(
  session: MatchSession,
  assignments: { stepId: string; teamId: string }[],
): MatchSession {
  const firstByStep = new Map<string, string>();
  for (const assignment of assignments) {
    if (assignment.teamId !== session.teamOneId && assignment.teamId !== session.teamTwoId) {
      throw new Error(`unknown team "${assignment.teamId}"`);
    }
    firstByStep.set(assignment.stepId, assignment.teamId);
  }

  let complete = true;
  const queue = session.queue.map((action, position) => {
    if (position < session.cursor) return action;
    const firstSide = phaseFirstSide(action, session);
    if (!firstSide) return action;
    const first = firstByStep.get(action.stepId);
    if (!first) {
      complete = false;
      return action;
    }
    return first === sideOfTeam(firstSide, session.teamOneId, session.teamTwoId)
      ? action
      : { ...action, side: oppositeSide(action.side) };
  });

  return MatchSessionSchema.parse({
    ...session,
    queue,
    firstTeamsSet: complete,
    updatedAt: new Date().toISOString(),
  });
}
export function closeRoomSession(session: MatchSession, at: string): MatchSession {
  // A finished match keeps its status so reopening it starts a fresh match
  // instead of resuming mid-way, while closedAt marks the room itself closed.
  if (session.status === 'finished') {
    if (session.closedAt !== null) return session;
    return MatchSessionSchema.parse({
      ...session,
      currentSlotLabel: null,
      currentBeatmapId: null,
      closedAt: at,
      updatedAt: at,
    });
  }
  const next: MatchSession = {
    ...session,
    status: 'closed',
    phase: 'aborted',
    currentSlotLabel: null,
    currentBeatmapId: null,
    closedAt: at,
    updatedAt: at,
  };
  return MatchSessionSchema.parse(next);
}

/** Re-opens a room whose session was closed while the room still exists. */
export function reopenRoomSession(session: MatchSession, at: string): MatchSession {
  if (session.status !== 'closed' && session.status !== 'aborted') return session;
  return MatchSessionSchema.parse({
    ...session,
    status: 'active',
    phase: session.matchKind === 'lobby' ? 'lobby' : nextPhase({ ...session, status: 'active' }),
    closedAt: null,
    updatedAt: at,
  });
}

export function linkRoom(
  session: MatchSession,
  roomId: string,
  roomName: string,
  at: string,
): MatchSession {
  const next: MatchSession = {
    ...session,
    roomId,
    roomName,
    updatedAt: at,
  };
  return MatchSessionSchema.parse(next);
}

/** Freezes the room's slot/team layout when a map starts. */
export function captureMatchPlayers(
  session: MatchSession,
  players: RoomPlayer[],
  at: string,
): MatchSession {
  return MatchSessionSchema.parse({
    ...session,
    matchPlayers: players.map((player) => ({
      userId: player.userId,
      username: player.username,
      slot: player.slot,
      team: player.team,
    })),
    updatedAt: at,
  });
}

/** Labels consumed by a pick or ban. Protects intentionally do not consume a map. */
export function usedSlotLabels(session: MatchSession): Set<string> {
  const used = new Set<string>();
  for (const action of session.actions) {
    if (action.slotLabel && action.kind !== 'protect') used.add(normalize(action.slotLabel));
  }
  return used;
}

export function protectedSlotLabels(session: MatchSession): Set<string> {
  const protectedLabels = new Set<string>();
  for (const action of session.actions) {
    if (action.slotLabel && action.kind === 'protect') {
      protectedLabels.add(normalize(action.slotLabel));
    }
  }
  return protectedLabels;
}

export function nextPhase(session: MatchSession): MatchSession['phase'] {
  if (session.status === 'finished') return 'finished';
  if (session.status === 'aborted') return 'aborted';
  const pending: PendingAction | null = session.queue[session.cursor] ?? null;
  if (pending) return pending.kind;

  const matchPoint = requiredWins(session.bestOf) - 1;
  return session.wins.team_one === matchPoint &&
    session.wins.team_two === matchPoint &&
    !session.results.some((entry) => !entry.winner || entry.needsReview)
    ? 'tiebreaker'
    : 'review';
}

function normalize(value: string): string {
  return value.trim().toUpperCase();
}