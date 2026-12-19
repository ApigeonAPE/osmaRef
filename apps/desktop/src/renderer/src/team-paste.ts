import { extractOsuId, type Team, type TeamMember } from '@osmaref/contracts';

export interface ParsedTeam {
  name: string;
  members: TeamMember[];
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitRawCells(line: string): string[] {
  const raw = line.includes('\t')
    ? line.split('\t')
    : line.includes(',')
      ? line.split(',')
      : line.trim().split(/\s{2,}/);
  return raw.map((cell) => cell.trim());
}

function splitCells(line: string): string[] {
  return splitRawCells(line).map((cell) => stripOuterQuotes(cell));
}

function stripWrappedTableQuotes(raw: string): string {
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  if (!inner.includes('"')) return inner;
  const nonEmptyLines = trimmed.split('\n').filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length === 0) return trimmed;
  const firstCells = splitRawCells(nonEmptyLines[0]!);
  const lastCells = splitRawCells(nonEmptyLines[nonEmptyLines.length - 1]!);
  const firstCell = firstCells[0] ?? '';
  const lastCell = lastCells[lastCells.length - 1] ?? '';
  const firstUnclosed =
    firstCell.startsWith('"') && !(firstCell.length >= 2 && firstCell.endsWith('"'));
  const lastUnopened =
    lastCell.endsWith('"') && !(lastCell.length >= 2 && lastCell.startsWith('"'));
  return firstUnclosed && lastUnopened ? inner : trimmed;
}

function parseUserId(cell: string): number | null {
  const trimmed = cell.trim();
  if (!trimmed) return null;
  if (/osu\.ppy\.sh|^https?:\/\//i.test(trimmed)) {
    return extractOsuId(trimmed, 'user');
  }
  const normalized = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^\d+$/.test(normalized)) {
    const id = Number(normalized);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

/**
 * Parses a pasted player/team roster table (TSV/CSV) of the form:
 * `UserID \t Username \t Team (optional)`
 *
 * Rows sharing the same non-empty team name are grouped into one team in first-seen
 * order. Rows with an empty team column become solo teams named after the player's
 * username (or `#<userId>` if username is missing).
 */
export function parseTeamsTable(raw: string): ParsedTeam[] {
  const cleaned = stripWrappedTableQuotes(raw);
  const lines = cleaned.split('\n');
  const teams: ParsedTeam[] = [];
  const byName = new Map<string, ParsedTeam>();

  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = splitCells(line);

    let idCol = -1;
    let userId: number | null = null;
    for (let i = 0; i < cells.length; i += 1) {
      const parsed = parseUserId(cells[i]!);
      if (parsed !== null) {
        idCol = i;
        userId = parsed;
        break;
      }
    }
    if (userId === null) continue;

    const rest = cells.filter((_, index) => index !== idCol);
    const username = (rest[0] ?? '').trim().slice(0, 64);
    const rawTeam = (rest[1] ?? '').trim().slice(0, 64);
    const teamName = (rawTeam || username || `#${userId}`).slice(0, 64);

    if (rawTeam) {
      const key = rawTeam.toLowerCase();
      let team = byName.get(key);
      if (!team) {
        team = { name: teamName, members: [] };
        byName.set(key, team);
        teams.push(team);
      }
      const existing = team.members.find((member) => member.userId === userId);
      if (!existing) {
        team.members.push({ userId, username });
      } else if (!existing.username && username) {
        existing.username = username;
      }
    } else {
      // Solo entry without a team column: keep as its own team, deduplicating by userId.
      const existingSolo = teams.find(
        (team) => team.members.length === 1 && team.members[0]!.userId === userId,
      );
      if (!existingSolo) {
        teams.push({ name: teamName, members: [{ userId, username }] });
      }
    }
  }

  return teams;
}

/**
 * Applies parsed teams to the existing roster without reusing removed team IDs,
 * so `pruneTournamentReferences` can accurately drop matches and groups pointing
 * at replaced teams.
 */
export function applyParsedTeams(
  existing: readonly Team[],
  incoming: readonly ParsedTeam[],
  mode: 'append' | 'replace',
): Team[] {
  let nextId = existing.reduce((max, team) => Math.max(max, team.id), -1) + 1;
  if (mode === 'replace') {
    return incoming.map((team, index) => ({
      id: nextId + index,
      name: team.name,
      captainUserId: null,
      members: team.members.map((member) => ({ ...member })),
      seed: null,
    }));
  }
  const merged: Team[] = existing.map((team) => ({
    ...team,
    members: team.members.map((member) => ({ ...member })),
  }));
  for (const team of incoming) {
    const matchTeam = merged.find(
      (entry) => entry.name.trim().toLowerCase() === team.name.trim().toLowerCase(),
    );
    if (matchTeam) {
      for (const member of team.members) {
        const matchMember = matchTeam.members.find((entry) => entry.userId === member.userId);
        if (!matchMember) {
          matchTeam.members.push({ ...member });
        } else if (!matchMember.username && member.username) {
          matchMember.username = member.username;
        }
      }
    } else {
      merged.push({
        id: nextId,
        name: team.name,
        captainUserId: null,
        members: team.members.map((member) => ({ ...member })),
        seed: null,
      });
      nextId += 1;
    }
  }
  return merged;
}
