import type { MatchFlow, PendingAction, TeamSide } from '@osmaref/contracts';

/**
 * Expands a phase-based flow into a flat action queue.
 *
 * Each phase expands to its own `countPerTeam` actions per team. Pick counts
 * are the regulation maps per team; the tiebreaker is an extra map.
 */
export function buildActionQueue(
  flow: MatchFlow,
  teamOneId: string,
  teamTwoId: string,
): PendingAction[] {
  const actions: PendingAction[] = [];
  for (const phase of flow.phases) {
    const count = phase.countPerTeam;
    if (count <= 0) continue;
    const sides: TeamSide[] = [];
    if (phase.phaseOrder === 'aabb') {
      for (let index = 0; index < count; index += 1) sides.push('team_one');
      for (let index = 0; index < count; index += 1) sides.push('team_two');
    } else if (phase.phaseOrder === 'abba') {
      const pattern: TeamSide[] = ['team_one', 'team_two', 'team_two', 'team_one'];
      for (let index = 0; index < count * 2; index += 1) {
        sides.push(pattern[index % pattern.length]!);
      }
    } else {
      for (let index = 0; index < count; index += 1) sides.push('team_one', 'team_two');
    }
    sides.forEach((side, index) => {
      actions.push(
        makeAction(phase.id, phase.action, side, index + 1, count, teamOneId, teamTwoId),
      );
    });
  }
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

export function describePendingAction(
  action: PendingAction | null,
  teamOneId: string,
  teamTwoId: string,
): string {
  if (!action) return 'Flow complete';
  const teamId = sideOfTeam(action.side, teamOneId, teamTwoId);
  const label = action.kind === 'protect' ? 'protect' : action.kind;
  return `${teamId} ${label} ${action.index}/${action.count}`;
}
