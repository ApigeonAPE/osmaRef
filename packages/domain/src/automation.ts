import type {
  AutomationAction,
  AutomationMessages,
  AutomationTrigger,
  MatchSession,
  Tournament,
} from '@osmaref/contracts';
import { findStageForMatch } from '@osmaref/contracts';

export interface TemplateContext {
  tournament: string;
  stage: string;
  match: string;
  team_red: string;
  team_blue: string;
  score_red: number;
  score_blue: number;
  beatmap: string;
  beatmap_id: string;
  action_team: string;
  action: string;
  action_next: string;
  next_team: string;
  mapscore_red: number;
  mapscore_blue: number;
  mapscore_diff: number;
  slot: string;
  winner: string;
}

export interface RenderedTemplate {
  text: string;
  /** Keys that resolved to an empty string, in first-seen order. */
  emptyKeys: string[];
}

/**
 * Renders a template and reports which variables were present but empty.
 * A message that references an empty variable is considered unusable: a
 * half-rendered line like `Next : ` is worse than no line at all.
 */
export function renderTemplateReport(
  template: string,
  context: Partial<TemplateContext>,
): RenderedTemplate {
  const emptyKeys: string[] = [];
  const text = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => {
    // Only own, top-level keys: inherited names like `constructor` must never
    // leak into a generated message.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return match;
    if (!Object.prototype.hasOwnProperty.call(context, key)) return match;
    const value = (context as Record<string, unknown>)[key];
    if (value === undefined || value === null) return match;
    const rendered = String(value);
    if (rendered === '' && !emptyKeys.includes(key)) emptyKeys.push(key);
    return rendered;
  });
  return { text, emptyKeys };
}

export function renderTemplate(template: string, context: Partial<TemplateContext>): string {
  return renderTemplateReport(template, context).text;
}

/** Actions configured for one trigger timing, in run order. */
export function automationActionsFor(
  automation: AutomationMessages,
  trigger: AutomationTrigger,
): AutomationAction[] {
  return automation[trigger];
}

export function buildTemplateContext(
  tournament: Tournament,
  session: MatchSession,
  teamRedName: string,
  teamBlueName: string,
  extra: Partial<TemplateContext> = {},
): TemplateContext {
  const current = session.actions.at(-1) ?? null;
  // A finished match must not advertise a next action: the flow can still hold
  // unused picks or bans after the deciding map, and those will never run.
  const next =
    session.status === 'finished' ? null : (session.queue[session.cursor] ?? null);
  const currentTeam = current
    ? current.teamId === session.teamOneId
      ? teamRedName
      : current.teamId === session.teamTwoId
        ? teamBlueName
        : ''
    : '';
  const nextTeam = next
    ? next.side === 'team_one'
      ? teamRedName
      : teamBlueName
    : '';
  const winner =
    extra.winner === 'team_one'
      ? teamRedName
      : extra.winner === 'team_two'
        ? teamBlueName
        : (extra.winner ?? '');
  const mapscoreDiff = Math.abs((extra.mapscore_red ?? 0) - (extra.mapscore_blue ?? 0));
  return {
    tournament: tournament.name,
    stage: findStageForMatch(tournament, session.matchId)?.name ?? '',
    match: session.matchName,
    team_red: teamRedName,
    team_blue: teamBlueName,
    score_red: session.wins.team_one,
    score_blue: session.wins.team_two,
    beatmap: '',
    beatmap_id: String(session.currentBeatmapId ?? ''),
    action_team: currentTeam,
    action: current?.kind ?? '',
    action_next: next?.kind ?? '',
    next_team: nextTeam,
    mapscore_red: extra.mapscore_red ?? 0,
    mapscore_blue: extra.mapscore_blue ?? 0,
    slot: session.currentSlotLabel ?? '',
    ...extra,
    winner,
    mapscore_diff: mapscoreDiff,
  };
}

/**
 * Applies `{{variables}}` to every configured message and drops blank entries
 * as well as entries that referenced an empty variable. The returned order is
 * the configured order.
 */
export function expandAutomationMessages(
  messages: string[],
  context: Partial<TemplateContext>,
  onDrop?: (dropped: { template: string; emptyKeys: string[] }) => void,
): string[] {
  const rendered: string[] = [];
  for (const template of messages) {
    const result = renderTemplateReport(template, context);
    const message = result.text.trim();
    if (!message) continue;
    if (result.emptyKeys.length > 0) {
      onDrop?.({ template, emptyKeys: result.emptyKeys });
      continue;
    }
    rendered.push(message);
  }
  return rendered;
}

/**
 * Built-in lines for one completed beatmap. A normal result renders three
 * lines. A skipped beatmap has no map score to show and a pending result has no
 * winner, so both drop the map score line. The Next segment is appended to the
 * series line only when it exists. Lobby sessions have no team sides, so they
 * pass `hasTeamSeries = false` and drop the series line entirely.
 */
export function formatResultMessages(
  context: Partial<TemplateContext>,
  hasMapScores = true,
  hasTeamSeries = true,
): string[] {
  const beatmap = context.beatmap?.trim() ?? '';
  const slot = context.slot?.trim() ?? '';
  const winner = context.winner?.trim() ?? '';
  const red = context.team_red?.trim() || 'Team 1';
  const blue = context.team_blue?.trim() || 'Team 2';
  const label = beatmap || slot || 'Beatmap';

  let series = `${red} | ${context.score_red ?? 0} - ${context.score_blue ?? 0} | ${blue}`;
  if (context.action_next && context.next_team) {
    series += ` \\\\ Next ${context.action_next}: ${context.next_team}`;
  }

  const lines: string[] = [];
  if (!winner) {
    lines.push(`${label} finished`);
  } else if (!hasMapScores) {
    lines.push(`${label} finished | ${winner} win`);
  } else {
    lines.push(`${label} finished | ${winner} win by ${context.mapscore_diff ?? 0}`);
  }
  if (winner && hasMapScores) {
    lines.push(
      `${red} score: ${context.mapscore_red ?? 0} | ${blue} score: ${context.mapscore_blue ?? 0}`,
    );
  }
  if (hasTeamSeries) lines.push(series);
  return lines.map((message) => message.slice(0, 450));
}
