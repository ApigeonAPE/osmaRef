import type { Match, Stage, Tournament } from '@osmaref/contracts';

export interface MatchPickEntry {
  tournament: Tournament;
  stage: Stage;
  match: Match;
  /** Original 0-based index inside `stage.matches`, kept for `#N` display. */
  index: number;
}

function sortBySchedule(entries: MatchPickEntry[]): MatchPickEntry[] {
  return entries.sort(
    (left, right) => Date.parse(left.match.scheduledAt) - Date.parse(right.match.scheduledAt),
  );
}

export function collectStageMatches(
  tournament: Tournament | null,
  stage: Stage | null,
): MatchPickEntry[] {
  if (!tournament || !stage) return [];
  return sortBySchedule(
    stage.matches.map((match, index) => ({
      tournament,
      stage,
      match,
      index,
    })),
  );
}

export function collectRefereeMatches(
  tournaments: Tournament[],
  userId: number | null,
): MatchPickEntry[] {
  if (userId === null) return [];
  const entries: MatchPickEntry[] = [];
  for (const tournament of tournaments) {
    for (const stage of tournament.stages) {
      stage.matches.forEach((match, index) => {
        if (match.refereeIds.includes(userId)) {
          entries.push({ tournament, stage, match, index });
        }
      });
    }
  }
  return sortBySchedule(entries);
}
