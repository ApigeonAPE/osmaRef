import type { MatchFlow, MatchSession, PendingAction, TeamSide } from '@osmaref/contracts';

/**
 * Expands a phase-based flow into a flat action queue.
 *
 * Each phase expands to its own `countPerTeam` actions per team. Pick counts
 * are the regulation maps per team; the tiebreaker is an extra map.
 * Phase `stepId` values are derived from array index (`phase:<index>`).
 */
export function buildActionQueue(
  flow: MatchFlow | null,
  teamOneId: string,
  teamTwoId: string,
): PendingAction[] {
  if (!flow) return [];
  const actions: PendingAction[] = [];
  flow.phases.forEach((phase, phaseIndex) => {
    const count = phase.countPerTeam;
    if (count <= 0) return;
    const stepId = `phase:${phaseIndex}`;
    const sides: TeamSide[] = [];
    if (phase.order === 'aabb') {
      for (let index = 0; index < count; index += 1) sides.push('team_one');
      for (let index = 0; index < count; index += 1) sides.push('team_two');
    } else if (phase.order === 'abba') {
      const pattern: TeamSide[] = ['team_one', 'team_two', 'team_two', 'team_one'];
      for (let index = 0; index < count * 2; index += 1) {
        sides.push(pattern[index % pattern.length]!);
      }
    } else {
      for (let index = 0; index < count; index += 1) sides.push('team_one', 'team_two');
    }
    sides.forEach((side, index) => {
      actions.push(
        makeAction(stepId, phase.action, side, index + 1, count, teamOneId, teamTwoId),
      );
    });
  });
  return actions;
}

function makeAction(
  phaseId: string,
  kind: PendingAction['kind'],
  side: TeamSide,
  index: number,
  count: number,
  teamOneId: string,
  teamTwoId: string,
): PendingAction {
  const teamId = side === 'team_one' ? teamOneId : teamTwoId;
  return {
    id: `${phaseId}:${teamId}:${index}`,
    stepId: phaseId,
    kind,
    side,
    index,
    count,
  };
}

export function sideOfTeam(side: TeamSide, teamOneId: string, teamTwoId: string): string {
  return side === 'team_one' ? teamOneId : teamTwoId;
}

export function oppositeSide(side: TeamSide): TeamSide {
  return side === 'team_one' ? 'team_two' : 'team_one';
}

/** Queue IDs retain the original phase side even after first-team changes. */
export function phaseFirstSide(
  action: PendingAction,
  session: MatchSession,
): TeamSide | null {
  if (action.grantedByResultId || action.id.startsWith(`${session.id}:trigger:`)) return null;
  return action.id === `${action.stepId}:${session.teamTwoId}:${action.index}`
    ? oppositeSide(action.side)
    : action.side;
}
