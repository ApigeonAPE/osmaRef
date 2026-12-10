import type {
  IrcChannelRecord,
  LobbyLogSummary,
  LogEntry,
  SessionEvent,
} from '@osmaref/contracts';
import { sessionEventDisplayCategory, sessionEventIsProblem } from '@osmaref/contracts';

export interface RuntimeLogExportMeta {
  exportedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  /** Set when the export was capped; older entries are not in the file. */
  truncatedTo?: number;
}

/** Diagnostics describe the current run; there is no version or arch to add. */
export type ConnectionLogExportMeta = RuntimeLogExportMeta;

export type LobbyLogExportMeta = LobbyLogSummary & {
  exportedAt: string;
  /** Channel file produced by the IRC wire log, when one exists. */
  rawLogPath?: string | null;
  /** Set when the export was capped; older entries are not in the file. */
  truncatedTo?: number;
};

export interface IrcChannelLogExportMeta {
  channel: string;
  exportedAt: string;
  truncatedTo?: number;
}

const PAYLOAD_LIMIT = 2000;
const TRUNCATION_MARKER = '… (truncated)';

/** Plain-text runtime log used by the logs-center export. */
export function formatRuntimeLog(entries: LogEntry[], meta: RuntimeLogExportMeta): string {
  return formatLogEntries('osmaRef Runtime Log', entries, meta);
}

/** Connection diagnostics of the current process, written on demand. */
export function formatConnectionLog(
  entries: LogEntry[],
  meta: ConnectionLogExportMeta,
): string {
  return formatLogEntries('osmaRef Connection Diagnostics', entries, meta);
}

/** Plain-text room log used by the lobby-logs export. */
export function formatLobbyLog(entries: SessionEvent[], meta: LobbyLogExportMeta): string {
  const ordered = [...entries].sort(
    (left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id),
  );

  let opCount = 0;
  let gameCount = 0;
  let msgCount = 0;
  const problems: SessionEvent[] = [];
  for (const entry of ordered) {
    const cat = sessionEventDisplayCategory(entry);
    if (cat === 'operation') opCount++;
    else if (cat === 'game') gameCount++;
    else msgCount++;
    if (sessionEventIsProblem(entry.type)) problems.push(entry);
  }

  const lines: string[] = [
    '==== HEADER ====',
    ...formatKvTable([
      ['Title', 'osmaRef Lobby Log'],
      ['Exported', meta.exportedAt],
      ['Session', meta.sessionId],
      ['Match', meta.matchName],
      ['Room', meta.roomId ?? '-'],
      ['Transport', meta.transport],
      ['Best of', String(meta.bestOf)],
      ['Status', meta.status],
      ['Time Span', formatTimeSpan(ordered.map((e) => e.at))],
      ['Entries', `${ordered.length} (Operation: ${opCount} | Game: ${gameCount} | Message: ${msgCount})`],
      ...(meta.truncatedTo ? [['Showing', `latest ${meta.truncatedTo}`] as [string, string]] : []),
      ...(meta.rawLogPath ? [['IRC Raw', meta.rawLogPath] as [string, string]] : []),
    ]),
  ];

  if (problems.length > 0) {
    lines.push('', `==== PROBLEMS SUMMARY (${problems.length}) ====`);
    const typeWidth = Math.max(16, ...problems.map((e) => e.type.length));
    for (const entry of problems) {
      lines.push(
        `${utcDate(entry.at)} ${utcTime(entry.at)}  [OP!]  ${entry.type.padEnd(typeWidth)}  ${entry.summary}`,
      );
    }
  }

  lines.push('', '==== TIMELINE ====');
  if (ordered.length === 0) {
    lines.push('(no entries)');
  } else {
    const segments = segmentLobbyEvents(ordered);
    const typeWidth = Math.max(18, ...ordered.map((e) => e.type.length));
    for (const seg of segments) {
      lines.push('', `--- ${seg.title} ---`);
      for (const entry of seg.events) {
        const display = sessionEventDisplayCategory(entry);
        const tag = lobbyTag(display, sessionEventIsProblem(entry.type));
        lines.push(
          `${utcTime(entry.at)}  ${tag}  ${entry.type.padEnd(typeWidth)}  ${entry.summary}`,
        );
        if (display !== 'message' && entry.payload !== undefined) {
          const payloadLines = formatPayloadLines(entry.payload);
          for (const pl of payloadLines) {
            lines.push(`    │ ${pl}`);
          }
        }
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

/** Plain-text IRC channel log grouped by UTC date. */
export function formatIrcChannelLog(
  records: IrcChannelRecord[],
  meta: IrcChannelLogExportMeta,
): string {
  const ordered = [...records].sort((a, b) => a.at.localeCompare(b.at));
  let inCount = 0;
  let outCount = 0;
  for (const r of ordered) {
    if (r.direction === 'in') inCount++;
    else outCount++;
  }

  const lines: string[] = [
    '==== HEADER ====',
    ...formatKvTable([
      ['Title', 'osmaRef IRC Channel Log'],
      ['Channel', meta.channel],
      ['Exported', meta.exportedAt],
      ['Time Span', formatTimeSpan(ordered.map((r) => r.at))],
      ['Entries', `${ordered.length} (In: ${inCount} | Out: ${outCount})`],
      ...(meta.truncatedTo ? [['Showing', `latest ${meta.truncatedTo}`] as [string, string]] : []),
    ]),
    '',
    '==== TIMELINE ====',
  ];

  if (ordered.length === 0) {
    lines.push('(no entries)');
  } else {
    let currentDate = '';
    for (const rec of ordered) {
      const date = utcDate(rec.at);
      if (date !== currentDate) {
        currentDate = date;
        lines.push('', `--- ${date} (UTC) ---`);
      }
      const dir = rec.direction === 'in' ? '[IN ]' : '[OUT]';
      const prefix = rec.action ? `* ${rec.nick} ` : `${rec.nick}: `;
      lines.push(`${utcTime(rec.at)}  ${dir}  ${prefix}${rec.text}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function formatLogEntries(
  title: string,
  entries: LogEntry[],
  meta: RuntimeLogExportMeta,
): string {
  const ordered = [...entries].sort(
    (left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id),
  );
  let debugCount = 0;
  let infoCount = 0;
  let warnCount = 0;
  let errorCount = 0;
  const errors: LogEntry[] = [];

  for (const entry of ordered) {
    if (entry.level === 'debug') debugCount++;
    else if (entry.level === 'warn') warnCount++;
    else if (entry.level === 'error') {
      errorCount++;
      errors.push(entry);
    } else {
      infoCount++;
    }
  }

  const lines: string[] = [
    '==== HEADER ====',
    ...formatKvTable([
      ['Title', title],
      ['Exported', meta.exportedAt],
      ['App', `${meta.appVersion} (${meta.platform} ${meta.arch})`],
      ['Time Span', formatTimeSpan(ordered.map((e) => e.at))],
      [
        'Entries',
        `${ordered.length} (Error: ${errorCount} | Warn: ${warnCount} | Info: ${infoCount} | Debug: ${debugCount})`,
      ],
      ...(meta.truncatedTo ? [['Showing', `latest ${meta.truncatedTo}`] as [string, string]] : []),
    ]),
  ];

  if (errors.length > 0 || warnCount > 0) {
    lines.push('', `==== ERRORS SUMMARY (Errors: ${errorCount} | Warns: ${warnCount}) ====`);
    if (errors.length === 0) {
      lines.push('(no error entries; see timeline for warnings)');
    } else {
      const scopeWidth = Math.max(10, ...errors.map((e) => e.scope.length));
      for (const entry of errors) {
        lines.push(
          `${utcDate(entry.at)} ${utcTime(entry.at)}  [ERR]  ${entry.scope.toUpperCase().padEnd(scopeWidth)}  ${entry.message}`,
        );
      }
    }
  }

  lines.push('', '==== TIMELINE ====');
  if (ordered.length === 0) {
    lines.push('(no entries)');
  } else {
    const scopeWidth = Math.max(10, ...ordered.map((entry) => entry.scope.length));
    let currentDate = '';
    for (const entry of ordered) {
      const date = utcDate(entry.at);
      if (date !== currentDate) {
        currentDate = date;
        lines.push('', `--- ${date} (UTC) ---`);
      }
      lines.push(
        `${utcTime(entry.at)}  ${levelTag(entry.level)}  ${entry.scope
          .toUpperCase()
          .padEnd(scopeWidth)}  ${entry.message}`,
      );
      if (entry.details) {
        for (const detailLine of entry.details.split(/\r?\n/)) {
          lines.push(`    │ ${detailLine}`);
        }
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

interface LobbySegment {
  title: string;
  events: SessionEvent[];
}

function segmentLobbyEvents(ordered: SessionEvent[]): LobbySegment[] {
  const segments: LobbySegment[] = [];
  let current: LobbySegment = {
    title: 'Lobby & Setup',
    events: [],
  };
  let mapIndex = 0;
  let lastDate = ordered[0] ? utcDate(ordered[0].at) : '';

  const pushCurrent = () => {
    if (current.events.length > 0) {
      segments.push(current);
    }
  };

  for (const entry of ordered) {
    const entryDate = utcDate(entry.at);
    const dateSuffix = entryDate !== lastDate ? ` [${entryDate} UTC]` : '';
    lastDate = entryDate;

    if (entry.type === 'match_started') {
      pushCurrent();
      mapIndex++;
      const payload = asRecord(entry.payload);
      const slot = typeof payload?.slotLabel === 'string' ? payload.slotLabel : null;
      const beatmapId =
        typeof payload?.beatmapId === 'number' || typeof payload?.beatmapId === 'string'
          ? String(payload.beatmapId)
          : null;
      const mapLabel = slot ?? (beatmapId ? `beatmap ${beatmapId}` : 'Match');
      const mapDetail = slot && beatmapId ? ` (beatmap ${beatmapId})` : '';
      current = {
        title: `Map ${mapIndex}: ${mapLabel}${mapDetail}${dateSuffix}`,
        events: [entry],
      };
      continue;
    }

    if (
      (entry.type === 'match_finished' || entry.type === 'result_committed') &&
      current.title.startsWith('Map ')
    ) {
      current.events.push(entry);
      pushCurrent();
      current = {
        title: `Post-match${dateSuffix}`,
        events: [],
      };
      continue;
    }

    current.events.push(entry);
  }

  pushCurrent();
  return segments;
}

function formatKvTable(rows: Array<[string, string]>): string[] {
  const keyWidth = Math.max(10, ...rows.map(([k]) => k.length + 1));
  return rows.map(([k, v]) => `${`${k}:`.padEnd(keyWidth)} ${v}`);
}

function formatTimeSpan(timestamps: string[]): string {
  if (timestamps.length === 0) return '-';
  let min = timestamps[0]!;
  let max = timestamps[0]!;
  for (const ts of timestamps) {
    if (ts < min) min = ts;
    if (ts > max) max = ts;
  }
  return min === max ? min : `${min} .. ${max}`;
}

function utcDate(iso: string): string {
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}

function utcTime(iso: string): string {
  const tIdx = iso.indexOf('T');
  if (tIdx === -1) return iso;
  const rest = iso.slice(tIdx + 1);
  return rest.endsWith('Z') ? rest.slice(0, -1) : rest;
}

function levelTag(level: LogEntry['level']): string {
  switch (level) {
    case 'debug':
      return '[DBG]';
    case 'warn':
      return '[WRN]';
    case 'error':
      return '[ERR]';
    default:
      return '[INF]';
  }
}

function lobbyTag(
  category: ReturnType<typeof sessionEventDisplayCategory>,
  isProblem: boolean,
): string {
  if (isProblem) return '[OP!]';
  switch (category) {
    case 'operation':
      return '[OP ]';
    case 'game':
      return '[GAM]';
    default:
      return '[MSG]';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pushFormattedValue(rawLines: string[], prefix: string, value: unknown): void {
  const formatted = formatScalarOrJson(value);
  const parts = formatted.split(/\r?\n/);
  rawLines.push(`${prefix}${parts[0] ?? ''}`);
  const continuationIndent = ' '.repeat(prefix.length);
  for (let i = 1; i < parts.length; i += 1) {
    rawLines.push(`${continuationIndent}${parts[i]}`);
  }
}

/**
 * Formats an event payload as indented `key: value` lines, expanding arrays
 * item-by-item and capping total output at `PAYLOAD_LIMIT` characters.
 */
export function formatPayloadLines(value: unknown): string[] {
  const rawLines: string[] = [];
  const rec = asRecord(value);
  if (rec) {
    for (const [key, val] of Object.entries(rec)) {
      if (Array.isArray(val)) {
        if (val.length === 0) {
          rawLines.push(`${key}: []`);
        } else {
          rawLines.push(`${key}:`);
          for (const item of val) {
            pushFormattedValue(rawLines, '  - ', item);
          }
        }
      } else {
        pushFormattedValue(rawLines, `${key}: `, val);
      }
    }
  } else {
    pushFormattedValue(rawLines, '', value);
  }

  const out: string[] = [];
  let total = 0;
  for (const line of rawLines) {
    if (total + line.length > PAYLOAD_LIMIT) {
      const remaining = Math.max(0, PAYLOAD_LIMIT - total - TRUNCATION_MARKER.length);
      out.push(`${line.slice(0, remaining)}${TRUNCATION_MARKER}`);
      break;
    }
    out.push(line);
    total += line.length + 1;
  }
  return out;
}

function formatScalarOrJson(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
