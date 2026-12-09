import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, dialog } from 'electron';
import { formatConnectionLog, formatLobbyLog, formatRuntimeLog } from '@osmaref/domain';
import type { LobbyLogSummary } from '@osmaref/contracts';
import type { AppStore } from './store';
import type { AppLogger } from './logger';
import { channelFilePath } from './irc-log';

const LOG_FILTERS = [
  { name: 'Log file', extensions: ['log'] },
  { name: 'Text file', extensions: ['txt'] },
];

/** Older rows are excluded so a long history cannot freeze the export. */
const EXPORT_RUNTIME_LIMIT = 10000;
/** Room logs grow with every chat message, so cap the exported window too. */
const EXPORT_SESSION_LIMIT = 20000;

export async function exportRuntimeLog(store: AppStore): Promise<string | null> {
  const total = store.countRuntimeLogs();
  const entries = store.listRuntimeLogs(EXPORT_RUNTIME_LIMIT);
  const result = await dialog.showSaveDialog({
    title: 'Export runtime logs',
    defaultPath: `osmaRef-runtime-${fileStamp()}.log`,
    filters: LOG_FILTERS,
  });
  if (result.canceled || !result.filePath) return null;
  const text = formatRuntimeLog(entries, {
    exportedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    truncatedTo: total > entries.length ? EXPORT_RUNTIME_LIMIT : undefined,
  });
  await writeFile(result.filePath, text, 'utf8');
  return result.filePath;
}

/** Diagnostics already live in memory (≤ 500), so the whole snapshot is exported. */
export async function exportDiagnostics(logger: AppLogger): Promise<string | null> {
  const entries = logger.getDiagnostics(500);
  if (entries.length === 0) return null;
  const result = await dialog.showSaveDialog({
    title: 'Export connection diagnostics',
    defaultPath: `osmaRef-diagnostics-${fileStamp()}.log`,
    filters: LOG_FILTERS,
  });
  if (result.canceled || !result.filePath) return null;
  const text = formatConnectionLog(entries, {
    exportedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
  });
  await writeFile(result.filePath, text, 'utf8');
  return result.filePath;
}

export async function exportSessionLog(
  store: AppStore,
  sessionId: string,
): Promise<string | null> {
  const summary = store.listLobbyLogs().find((entry) => entry.sessionId === sessionId);
  if (!summary) throw new Error('room log not found');
  const entries = store.listEvents(sessionId, EXPORT_SESSION_LIMIT);
  const stem = safeFileStem(summary.matchName) || safeFileStem(summary.sessionId) || 'room';
  const result = await dialog.showSaveDialog({
    title: 'Export room log',
    defaultPath: `osmaRef-room-${stem}-${fileStamp()}.log`,
    filters: LOG_FILTERS,
  });
  if (result.canceled || !result.filePath) return null;
  const text = formatLobbyLog(entries, {
    ...summary,
    exportedAt: new Date().toISOString(),
    truncatedTo: summary.entryCount > entries.length ? EXPORT_SESSION_LIMIT : undefined,
    rawLogPath: channelLogPath(summary.transport, summary.roomId),
  });
  await writeFile(result.filePath, text, 'utf8');
  return result.filePath;
}

/** Points at the raw channel file when one exists for this IRC room. */
function channelLogPath(
  transport: LobbyLogSummary['transport'],
  roomId: string | null,
): string | null {
  if (transport !== 'irc' || !roomId) return null;
  const channel = roomId.startsWith('#') ? roomId : `#mp_${roomId}`;
  const path = channelFilePath(join(app.getPath('userData'), 'logs', 'irc'), channel);
  return existsSync(path) ? path : null;
}

function fileStamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .replace(/\..*$/, '');
}

function safeFileStem(value: string): string {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}
