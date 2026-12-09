import type { LobbyLogSummary, LogEntry, SessionEvent } from '@osmaref/contracts';
import { sessionEventDisplayCategory } from '@osmaref/contracts';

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

const SEPARATOR = '-'.repeat(78);
const PAYLOAD_LIMIT = 2000;
const TRUNCATION_MARKER = '… (truncated)';

/** Plain-text runtime log used by the settings-page export. */
export function formatRuntimeLog(entries: LogEntry[], meta: RuntimeLogExportMeta): string {
  const lines = [
    'osmaRef runtime log',
    `exported: ${meta.exportedAt}`,
    `app: ${meta.appVersion} (${meta.platform} ${meta.arch})`,
    `entries: ${entries.length}`,
    ...(meta.truncatedTo ? [`showing latest ${meta.truncatedTo}`] : []),
    SEPARATOR,
  ];
  appendEntries(lines, entries);
  return `${lines.join('\n')}\n`;
}

/** Connection diagnostics of the current process, written on demand. */
export function formatConnectionLog(
  entries: LogEntry[],
  meta: ConnectionLogExportMeta,
): string {
  const lines = [
    'osmaRef connection diagnostics',
    `exported: ${meta.exportedAt}`,
    `app: ${meta.appVersion} (${meta.platform} ${meta.arch})`,
    `entries: ${entries.length}`,
    ...(meta.truncatedTo ? [`showing latest ${meta.truncatedTo}`] : []),
    SEPARATOR,
  ];
  appendEntries(lines, entries);
  return `${lines.join('\n')}\n`;
}

/** Plain-text room log used by the lobby-logs page export. */
export function formatLobbyLog(entries: SessionEvent[], meta: LobbyLogExportMeta): string {
  const ordered = [...entries].sort(
    (left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id),
  );
  const lines = [
    'osmaRef lobby log',
    `exported: ${meta.exportedAt}`,
    `session: ${meta.sessionId}`,
    `match: ${meta.matchName}`,
    `room: ${meta.roomId ?? '-'}`,
    `transport: ${meta.transport}`,
    `best of: ${meta.bestOf}`,
    `status: ${meta.status}`,
    `entries: ${ordered.length}`,
    ...(meta.truncatedTo ? [`showing latest ${meta.truncatedTo}`] : []),
    ...(meta.rawLogPath ? [`irc raw: ${meta.rawLogPath}`] : []),
    SEPARATOR,
  ];
  for (const entry of ordered) {
    const display = sessionEventDisplayCategory(entry);
    lines.push(
      `${entry.at}  ${display.toUpperCase().padEnd(9)}  ${entry.type.padEnd(20)}  ${entry.summary}`,
    );
    if (display !== 'message' && entry.payload !== undefined) {
      const payload = compactJson(entry.payload);
      if (payload) lines.push(`    payload: ${payload}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Shared body of the runtime and diagnostics formats. */
function appendEntries(lines: string[], entries: LogEntry[]): void {
  const scopeWidth = Math.max(10, ...entries.map((entry) => entry.scope.length));
  for (const entry of entries) {
    lines.push(
      `${entry.at}  ${levelLabel(entry.level).padEnd(5)}  ${entry.scope
        .toUpperCase()
        .padEnd(scopeWidth)}  ${entry.message}`,
    );
    if (entry.details) lines.push(indent(entry.details));
  }
}

function levelLabel(level: LogEntry['level']): string {
  switch (level) {
    case 'debug':
      return 'DEBUG';
    case 'warn':
      return 'WARN';
    case 'error':
      return 'ERROR';
    default:
      return 'INFO';
  }
}

function indent(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join('\n');
}

function compactJson(value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    if (!text) return null;
    if (text.length <= PAYLOAD_LIMIT) return text;
    return `${text.slice(0, PAYLOAD_LIMIT - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`;
  } catch {
    return null;
  }
}
