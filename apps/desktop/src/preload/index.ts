import { contextBridge, ipcRenderer } from 'electron';

function readInitialTheme(): 'dark' | 'light' | null {
  const prefix = '--osmaref-theme=';
  for (const arg of process.argv) {
    if (!arg.startsWith(prefix)) continue;
    const value = arg.slice(prefix.length);
    if (value === 'dark' || value === 'light') return value;
  }
  return null;
}

function applyInitialTheme(): void {
  const initialTheme = readInitialTheme();
  if (!initialTheme) return;

  interface PreloadRoot {
    dataset: Record<string, string | undefined>;
  }
  interface PreloadDocument {
    documentElement: PreloadRoot | null;
  }
  interface PreloadObserver {
    observe: (target: PreloadDocument, options: { childList: boolean }) => void;
    disconnect: () => void;
  }
  interface PreloadGlobal {
    document?: PreloadDocument;
    MutationObserver?: new (callback: () => void) => PreloadObserver;
    addEventListener?: (
      type: string,
      listener: () => void,
      options?: { once?: boolean },
    ) => void;
  }

  const g = globalThis as unknown as PreloadGlobal;
  const doc = g.document;
  if (!doc) return;
  if (doc.documentElement) {
    doc.documentElement.dataset.theme = initialTheme;
    return;
  }
  if (!g.MutationObserver) return;
  const observer = new g.MutationObserver(() => {
    if (!doc.documentElement) return;
    doc.documentElement.dataset.theme = initialTheme;
    observer.disconnect();
  });
  observer.observe(doc, { childList: true });
  g.addEventListener?.(
    'DOMContentLoaded',
    () => {
      if (doc.documentElement && !doc.documentElement.dataset.theme) {
        doc.documentElement.dataset.theme = initialTheme;
      }
      observer.disconnect();
    },
    { once: true },
  );
}

applyInitialTheme();
import {
  IPC,
  type ChatMessage,
  type DesktopApi,
  type DesktopEvent,
  type ImportPreview,
  type LobbyLogSummary,
  type LogEntry,
  type MatchSession,
  type MayumiSessionStatus,
  type MayumiTournamentSummary,
  type MpCommandResult,
  type RoomSnapshot,
  type ServerStatus,
  type SessionEvent,
  type Settings,
  type Tournament,
  type UpdateCheckResult,
  type UpdateState,
  type WinByRule,
} from '@osmaref/contracts';

/**
 * Electron prefixes every rejected `invoke` with the channel and an `Error:`
 * label. The renderer only ever wants the handler's own message.
 */
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;

const invoke = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (cause) {
    if (cause instanceof Error) {
      const message = cause.message.replace(IPC_ERROR_PREFIX, '');
      if (message !== cause.message) throw new Error(message);
    }
    throw cause;
  }
};

const api: DesktopApi = {
  app: {
    getState: () => invoke(IPC.appState),
    getVersion: () => invoke<string>(IPC.appVersion),
    getSettings: () => invoke<Settings>(IPC.appSettings),
    saveSettings: (patch) => invoke<Settings>(IPC.appSettingsSave, patch),
    setIrcPassword: (password) => invoke<void>(IPC.appIrcPassword, password),
    clearIrcPassword: () => invoke<void>(IPC.appIrcPasswordClear),
    hasIrcPassword: () => invoke<boolean>(IPC.appIrcPasswordHas),
    openExternal: (url) => invoke<void>(IPC.appOpenExternal, url),
    copyText: (text) => invoke<void>(IPC.appCopyText, text),
    getLogs: (limit) => invoke<LogEntry[]>(IPC.appLogs, limit),
    getConnectionDiagnostics: (limit) =>
      invoke<LogEntry[]>(IPC.appConnectionDiagnostics, limit),
    clearRuntimeLogs: () => invoke<void>(IPC.appClearRuntimeLogs),
    openLogsDir: () => invoke<void>(IPC.appOpenLogsDir),
    exportAllLogs: () => invoke<string | null>(IPC.appExportAllLogs),
    clientLog: (input) => invoke<void>(IPC.appClientLog, input),
    isUpdateSupported: () => invoke<boolean>(IPC.appUpdateSupported),
    getUpdateState: () => invoke<UpdateState>(IPC.appUpdateState),
    checkUpdate: () => invoke<UpdateCheckResult>(IPC.appUpdateCheck),
    downloadUpdate: () => invoke<void>(IPC.appUpdateDownload),
    cancelUpdateDownload: () => invoke<void>(IPC.appUpdateCancel),
    installUpdate: () => invoke<void>(IPC.appUpdateInstall),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: DesktopEvent) => listener(payload);
      ipcRenderer.on(IPC.event, handler);
      return () => {
        ipcRenderer.removeListener(IPC.event, handler);
      };
    },
  },
  tournaments: {
    list: () => invoke<Tournament[]>(IPC.tournamentsList),
    get: (id) => invoke<Tournament | null>(IPC.tournamentsGet, id),
    save: (tournament) => invoke<Tournament>(IPC.tournamentsSave, tournament),
    remove: (id) => invoke<void>(IPC.tournamentsRemove, id),
    create: (name) => invoke<Tournament>(IPC.tournamentsCreate, name),
    exportFile: (id) => invoke<string | null>(IPC.tournamentsExport, id),
    importFile: () => invoke<ImportPreview | null>(IPC.tournamentsImportFile),
    importBracket: () => invoke<ImportPreview | null>(IPC.tournamentsImportBracket),
    applyImport: (preview) => invoke<Tournament>(IPC.tournamentsApplyImport, preview),
    addRoomLink: (input) => invoke<Tournament>(IPC.tournamentsAddRoomLink, input),
    removeRoomLink: (input) => invoke<Tournament>(IPC.tournamentsRemoveRoomLink, input),
  },
  mayumi: {
    list: () => invoke<MayumiTournamentSummary[]>(IPC.mayumiList),
    preview: (abbreviation, platform) =>
      invoke<ImportPreview>(IPC.mayumiPreview, abbreviation, platform),
    login: () => invoke<MayumiSessionStatus>(IPC.mayumiLogin),
    logout: () => invoke<MayumiSessionStatus>(IPC.mayumiLogout),
    status: () => invoke<MayumiSessionStatus>(IPC.mayumiStatus),
  },
  sessions: {
    list: () => invoke<MatchSession[]>(IPC.sessionsList),
    get: (id) => invoke<MatchSession | null>(IPC.sessionsGet, id),
    open: (input) => invoke<MatchSession>(IPC.sessionsOpen, input),
    openQuick: (input) => invoke<MatchSession>(IPC.sessionsOpenQuick, input),
    join: (input) => invoke<MatchSession>(IPC.sessionsJoin, input),
    close: (id) => invoke<void>(IPC.sessionsClose, id),
    remove: (id) => invoke<void>(IPC.sessionsRemove, id),
    applyAction: (input) => invoke<MatchSession>(IPC.sessionsApplyAction, input),
    skipScore: (input) => invoke<MatchSession>(IPC.sessionsSkipScore, input),
    syncMatch: (sessionId: string) => invoke<MatchSession>(IPC.sessionsSyncMatch, sessionId),
    syncConfig: (sessionId: string) => invoke<MatchSession>(IPC.sessionsSyncConfig, sessionId),
    undo: (id) => invoke<MatchSession>(IPC.sessionsUndo, id),
    adjustScore: (input) => invoke<MatchSession>(IPC.sessionsAdjustScore, input),
    setFirstTeams: (input) => invoke<MatchSession>(IPC.sessionsSetFirstTeams, input),
    bindMatch: (input) => invoke<MatchSession>(IPC.sessionsBindMatch, input),
    setPlaylistMods: (input) => invoke<void>(IPC.sessionsSetPlaylistMods, input),
    selectBeatmap: (input) => invoke(IPC.sessionsSelectBeatmap, input),
    startMatch: (input) => invoke<void>(IPC.sessionsStartMatch, input),
    addPlaylistBeatmap: (input) => invoke<void>(IPC.sessionsAddPlaylistBeatmap, input),
    removePlaylistBeatmap: (input) => invoke<void>(IPC.sessionsRemovePlaylistBeatmap, input),
    invitePlayer: (input) => invoke<void>(IPC.sessionsInvitePlayer, input),
    kickPlayer: (input) => invoke<void>(IPC.sessionsKickPlayer, input),
    syncRoom: (sessionId) => invoke<void>(IPC.sessionsSyncRoom, sessionId),
    sendLastMapResult: (sessionId) => invoke<void>(IPC.sessionsSendLastMapResult, sessionId),
    updateRoomSettings: (input) => invoke<void>(IPC.sessionsUpdateRoomSettings, input),
    getEvents: (id, limit) => invoke<SessionEvent[]>(IPC.sessionsEvents, id, limit),
    getRoom: (id) => invoke<RoomSnapshot | null>(IPC.sessionsRoom, id),
    listLogs: () => invoke<LobbyLogSummary[]>(IPC.sessionsListLogs),
    exportLog: (sessionId) => invoke<string | null>(IPC.sessionsExportLog, sessionId),
    deleteLog: (sessionId) => invoke<void>(IPC.sessionsDeleteLog, sessionId),
  },
  winby: {
    list: () => invoke<WinByRule[]>(IPC.winbyList),
    importFile: () => invoke<WinByRule | null>(IPC.winbyImportFile),
    exportFile: (id) => invoke<string | null>(IPC.winbyExport, id),
    remove: (id) => invoke<WinByRule[]>(IPC.winbyRemove, id),
  },
  connection: {
    connectIrc: (input) => invoke(IPC.connectionConnectIrc, input),
    autoConnect: () => invoke(IPC.connectionAutoConnect),
    connectHub: () => invoke(IPC.connectionConnectHub),
    disconnect: (kind) => invoke(IPC.connectionDisconnect, kind),
    joinChannel: (channel) => invoke<void>(IPC.connectionJoinChannel, channel),
  },
  chat: {
    send: (sessionId, text) => invoke<MpCommandResult | null>(IPC.chatSend, sessionId, text),
    history: (sessionId, limit) => invoke<ChatMessage[]>(IPC.chatHistory, sessionId, limit),
  },
  auth: {
    login: () => invoke<ServerStatus>(IPC.authLogin),
    logout: () => invoke<ServerStatus>(IPC.authLogout),
    status: () => invoke<ServerStatus>(IPC.authStatus),
  },
  osu: {
    lookupUser: (userId) => invoke(IPC.osuLookupUser, userId),
    lookupUserByName: (username) => invoke(IPC.osuLookupUserByName, username),
    lookupBeatmaps: (input) => invoke(IPC.osuLookupBeatmaps, input),
  },
};

contextBridge.exposeInMainWorld('osmaRef', api);