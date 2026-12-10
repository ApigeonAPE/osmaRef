import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, dialog, shell, type BrowserWindow } from 'electron';
import {
  formatConnectionLog,
  formatIrcChannelLog,
  formatLobbyLog,
  formatRuntimeLog,
} from '@osmaref/domain';
import type { LobbyLogSummary } from '@osmaref/contracts';
import type { AppStore } from './store';
import type { AppLogger } from './logger';
import { channelFilePath, listChannelLogs, readChannelLogAll } from './irc-log';
import { buildZip, type ZipEntryInput } from './zip';

const LOG_FILTERS = [
  { name: 'Log file', extensions: ['log'] },
  { name: 'Text file', extensions: ['txt'] },
];

/** Older rows are excluded so a long history cannot freeze the export. */
const EXPORT_RUNTIME_LIMIT = 10000;
/** Room logs grow with every chat message, so cap the exported window too. */
const EXPORT_SESSION_LIMIT = 20000;

export async function exportSessionLog(
  store: AppStore,
  sessionId: string,
  parentWindow?: BrowserWindow | null,
): Promise<string | null> {
  const summary = store.listLobbyLogs().find((entry) => entry.sessionId === sessionId);
  if (!summary) throw new Error('room log not found');
  const entries = store.listEvents(sessionId, EXPORT_SESSION_LIMIT);
  const stem = safeFileStem(summary.matchName) || safeFileStem(summary.sessionId) || 'room';
  const dialogOptions = {
    title: 'Export room log',
    defaultPath: `osmaRef-room-${stem}-${fileStamp()}.log`,
    filters: LOG_FILTERS,
  };
  const result = parentWindow
    ? await dialog.showSaveDialog(parentWindow, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions);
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

/** Opens the local logs directory in the OS file explorer. */
export async function openLogsDir(): Promise<void> {
  const logsDir = join(app.getPath('userData'), 'logs');
  await mkdir(logsDir, { recursive: true });
  const error = await shell.openPath(logsDir);
  if (error) throw new Error(error);
}

/**
 * Bundles runtime logs, connection diagnostics, crash logs, all lobby logs,
 * and any local IRC channel logs into a single ZIP.
 */
export async function exportAllLogs(
  store: AppStore,
  logger: AppLogger,
  parentWindow?: BrowserWindow | null,
): Promise<string | null> {
  const dialogOptions = {
    title: 'Export all logs',
    defaultPath: `osmaRef-logs-${fileStamp()}.zip`,
    filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
  };
  const result = parentWindow
    ? await dialog.showSaveDialog(parentWindow, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions);
  if (result.canceled || !result.filePath) return null;

  const exportedAt = new Date().toISOString();
  const appVersion = app.getVersion();
  const zipEntries: ZipEntryInput[] = [];

  const runtimeTotal = store.countRuntimeLogs();
  const runtimeEntries = store.listRuntimeLogs(EXPORT_RUNTIME_LIMIT);
  zipEntries.push({
    name: 'runtime.log',
    data: formatRuntimeLog(runtimeEntries, {
      exportedAt,
      appVersion,
      platform: process.platform,
      arch: process.arch,
      truncatedTo: runtimeTotal > runtimeEntries.length ? EXPORT_RUNTIME_LIMIT : undefined,
    }),
  });

  const diagnostics = logger.getDiagnostics(500);
  if (diagnostics.length > 0) {
    zipEntries.push({
      name: 'diagnostics.log',
      data: formatConnectionLog(diagnostics, {
        exportedAt,
        appVersion,
        platform: process.platform,
        arch: process.arch,
      }),
    });
  }

  const logsDir = join(app.getPath('userData'), 'logs');
  try {
    const dirEntries = await readdir(logsDir);
    for (const name of dirEntries) {
      if (name === 'crash.log' || name.startsWith('crash.log.')) {
        const content = await readFile(join(logsDir, name));
        zipEntries.push({ name, data: content });
      }
    }
  } catch {
    // Logs directory may not exist yet.
  }

  for (const summary of store.listLobbyLogs()) {
    const entries = store.listEvents(summary.sessionId, EXPORT_SESSION_LIMIT);
    const stem = safeFileStem(summary.matchName) || safeFileStem(summary.sessionId) || 'room';
    const shortId = summary.sessionId.slice(0, 8);
    zipEntries.push({
      name: `lobbies/${stem}-${shortId}.log`,
      data: formatLobbyLog(entries, {
        ...summary,
        exportedAt,
        truncatedTo: summary.entryCount > entries.length ? EXPORT_SESSION_LIMIT : undefined,
        rawLogPath: channelLogPath(summary.transport, summary.roomId),
      }),
    });
  }

  const ircDir = join(logsDir, 'irc');
  const channels = await listChannelLogs(ircDir);
  for (const ch of channels) {
    const { records, rawNdjson } = await readChannelLogAll(ircDir, ch.fileKey);
    if (records.length > 0) {
      zipEntries.push({
        name: `irc/${ch.fileKey}.log`,
        data: formatIrcChannelLog(records, {
          channel: ch.channel,
          exportedAt,
        }),
      });
    }
    if (rawNdjson.length > 0) {
      zipEntries.push({
        name: `irc/${ch.fileKey}.ndjson`,
        data: rawNdjson,
      });
    }
  }

  const zipBuffer = await buildZip(zipEntries);
  await writeFile(result.filePath, zipBuffer);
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
