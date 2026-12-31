import { app, BrowserWindow, dialog, nativeTheme, net, protocol, session, shell } from 'electron';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { IPC, resolveTheme, type ResolvedTheme } from '@osmaref/contracts';
import {
  StoreMigrationDeclinedError,
  createAppStore,
  formatMigrationDialog,
} from './store';
import { SettingsStore } from './settings';
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, WindowStateStore } from './window-state';
import { WinByStore } from './winby-store';
import { TokenVault } from './token-vault';
import { ServerClient } from './server-client';
import { ConnectionManager } from './connections';
import { TournamentImporter } from './importer';
import { MayumiClient } from './mayumi-client';
import { MayumiSession } from './mayumi-session';
import { MayumiSync } from './mayumi-sync';
import { AppLogger } from './logger';
import { registerIpc } from './ipc';
import { CoverCache, COVER_SCHEME } from './covers';
import { UpdateManager, updatesSupported } from './update';
import { crashLogPath, writeCrashLog } from './crash-log';
import { IrcChannelLog } from './irc-log';
import { createAppFetch, createIrcSocketConnector } from './network';

let mainWindow: BrowserWindow | null = null;
let windowState: WindowStateStore | null = null;
let settingsStore: SettingsStore | null = null;
let quitting = false;
/** Assigned once the store is open; crash hooks run before that point too. */
let loggerRef: AppLogger | null = null;

const isMac = process.platform === 'darwin';
const smokeTest = process.argv.includes('--smoke-test');
const devIcon = join(__dirname, '../../build', isMac ? 'icon.png' : 'icon.ico');

// Keep all writable state under a stable, plain directory. Chromium caches do not
// belong in a roaming profile, and the scoped package name is a poor Windows path.
app.setName('osmaRef');
const localAppData = process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined;
const smokeUserData = smokeTest ? app.commandLine.getSwitchValue('user-data-dir') : '';
app.setPath('userData', smokeUserData || join(localAppData ?? app.getPath('appData'), 'osmaRef'));

// The renderer loads saved covers through this scheme, so it has to be declared
// before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: COVER_SCHEME, privileges: { standard: true, secure: true } },
]);

const gotLock = app.requestSingleInstanceLock();
if (gotLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

process.on('uncaughtException', (error) => {
  writeCrashLog('uncaught exception', error.stack ?? error.message);
  loggerRef?.runtime('error', 'app', `uncaught exception: ${error.message}`, error.stack);
  writeCrashLog('connection diagnostics', diagnosticDump());
  dialog.showErrorBox('osmaRef stopped', `${error.message}\n\n${crashLogPath()}`);
  app.exit(1);
});

process.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  writeCrashLog('unhandled rejection', error.stack ?? error.message);
  loggerRef?.runtime('warn', 'app', `unhandled rejection: ${error.message}`, error.stack);
});

app.on('render-process-gone', (_event, _contents, details) => {
  const body = `reason: ${details.reason}\nexit code: ${details.exitCode}`;
  writeCrashLog('renderer process gone', body);
  loggerRef?.runtime('error', 'renderer', `renderer process gone: ${details.reason}`);
});

app.on('child-process-gone', (_event, details) => {
  const body = `type: ${details.type}\nreason: ${details.reason}\nexit code: ${details.exitCode}`;
  writeCrashLog('child process gone', body);
  loggerRef?.runtime('error', 'app', `child process gone: ${details.type} ${details.reason}`);
});

function diagnosticDump(): string | undefined {
  const entries = loggerRef?.getDiagnostics(100) ?? [];
  if (entries.length === 0) return undefined;
  return entries
    .map((entry) => `${entry.at} ${entry.level.toUpperCase()} ${entry.scope} ${entry.message}`)
    .join('\n');
}

function resolveDialogLanguage(setting: string, systemLocale: string): 'en' | 'zh-CN' {
  if (setting === 'zh-CN') return 'zh-CN';
  if (setting === 'en') return 'en';
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

void bootstrap().catch((error: unknown) => {
  if (error instanceof StoreMigrationDeclinedError) {
    app.quit();
    return;
  }
  const failure = error instanceof Error ? error : new Error(String(error));
  writeCrashLog('startup failed', failure.stack ?? failure.message);
  loggerRef?.runtime('error', 'app', `startup failed: ${failure.message}`, failure.stack);
  dialog.showErrorBox('osmaRef could not start', `${failure.message}\n\n${crashLogPath()}`);
  app.exit(1);
});

async function bootstrap(): Promise<void> {
  if (!gotLock) {
    app.quit();
    return;
  }
  await app.whenReady();
  if (!app.isPackaged) app.dock?.setIcon(devIcon);

  const userData = app.getPath('userData');
  const settings = new SettingsStore(join(userData, 'config'));
  settingsStore = settings;
  const store = await createAppStore(join(userData, 'data'), {
    confirmMigration: async (pending) => {
      const language = resolveDialogLanguage(settings.get().language, app.getLocale());
      const { response } = await dialog.showMessageBox(formatMigrationDialog(pending, language));
      return response === 0;
    },
  });
  const windowStateStore = new WindowStateStore(join(userData, 'config'));
  windowState = windowStateStore;
  const winby = new WinByStore(join(userData, 'config'));
  const vault = new TokenVault(join(userData, 'credentials'));
  await settings.init();
  await vault.init();
  const logger = new AppLogger(store, { getLevel: () => settings.get().logLevel });
  loggerRef = logger;

  const ignoreSystemProxy = () => settings.get().ignoreSystemProxy;
  const appFetch = createAppFetch({
    ignoreSystemProxy,
    electronFetch: net.fetch.bind(net),
  });
  const ircConnectSocket = createIrcSocketConnector({
    ignoreSystemProxy,
    resolveProxy: (url) => session.defaultSession.resolveProxy(url),
  });

  const server = new ServerClient({
    getSettings: () => settings.get(),
    getTokens: () => vault.get(),
    setTokens: (tokens) => vault.set(tokens),
    onDiagnostic: (level, scope, message, details) =>
      logger.diagnostic(level, scope, message, details),
    fetchImpl: appFetch,
  });

  const connections = new ConnectionManager({
    store,
    settings,
    winby,
    server,
    logger,
    ircLog: new IrcChannelLog(join(userData, 'logs', 'irc'), (message) => {
      logger.runtime('warn', 'irc', `could not write the IRC channel log: ${message}`);
    }),
    fetchImpl: appFetch,
    ircConnectSocket,
    // Replaced by registerIpc once the window exists.
    emit: () => undefined,
  });
  const mayumi = new MayumiClient({ fetchImpl: appFetch });
  const mayumiSession = new MayumiSession(() => mainWindow, appFetch);
  const mayumiSync = new MayumiSync({
    session: mayumiSession,
    store,
    mayumi,
    fetch: appFetch,
    logger,
    tracingStore: store,
    onChanged: (tournament) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.event, { type: 'tournaments_changed' });
        mainWindow.webContents.send(IPC.event, {
          type: 'tracking_updated',
          name: tournament.name,
        });
      }
    },
    onFailed: (tournament) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.event, { type: 'tournaments_changed' });
        mainWindow.webContents.send(IPC.event, {
          type: 'tracking_failed',
          name: tournament.name,
        });
      }
    },
  });
  const importer = new TournamentImporter(store, logger, mayumi, winby);
  const covers = new CoverCache(join(userData, 'covers'), appFetch);
  covers.register();

  const updates = new UpdateManager(
    logger,
    settings,
    (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.event, event);
      }
    },
    appFetch,
  );

  registerIpc({
    store,
    settings,
    server,
    connections,
    importer,
    mayumi,
    mayumiSession,
    mayumiSync,
    covers,
    updates,
    winby,
    logger,
    getWindow: () => mainWindow,
  });

  createWindow();

  // Tracked Mayumi tournaments refresh in the background; nothing waits for it.
  void mayumiSync.traceOnStartup();

  if (updatesSupported && !smokeTest) {
    setTimeout(() => {
      void updates.check().catch((error: unknown) => {
        logger.runtime(
          'warn',
          'update',
          `startup check failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, 5_000);
  }
  logger.runtime(
    'info',
    'app',
    `osmaRef ${app.getVersion()} started (${process.platform} ${process.arch})`,
  );

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });

  app.on('activate', () => {
    if (!mainWindow) createWindow();
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  app.on('will-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    logger.runtime('info', 'app', 'osmaRef shutting down');
    void connections
      .shutdown()
      .catch((error: unknown) => {
        logger.runtime(
          'warn',
          'app',
          `shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        try {
          store.close();
        } catch (error) {
          logger.runtime('warn', 'app', `store close failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        app.quit();
      });
  });
}

function createWindow(): void {
  const restored = windowState;
  const initialTheme = resolveTheme(settingsStore?.get().theme, nativeTheme.shouldUseDarkColors);
  // Matches --surface-app in styles/themes/dark.css and styles/themes/light.css.
  const windowBackground: Record<ResolvedTheme, string> = {
    dark: '#121113',
    light: '#f2eff3',
  };
  const window = new BrowserWindow({
    ...(restored ? restored.options() : { width: 1440, height: 900 }),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    backgroundColor: windowBackground[initialTheme],
    title: 'osmaRef',
    ...(app.isPackaged || isMac ? {} : { icon: devIcon }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: [`--osmaref-theme=${initialTheme}`],
    },
  });

  mainWindow = window;

  window.once('ready-to-show', () => {
    if (restored?.isMaximized()) window.maximize();
    window.show();
  });
  restored?.track(window);
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    const allowed = process.env['ELECTRON_RENDERER_URL'];
    if (!allowed || !url.startsWith(allowed)) {
      event.preventDefault();
    }
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  // DevTools are only useful against the vite dev server (`npm run dev`) for
  // checking the UI; a packaged or smoke-test launch must not open them.
  if (devUrl && !smokeTest) {
    window.webContents.openDevTools();
  }

  // `--smoke-test` renders the app once and exits, so CI can verify the preload
  // bridge and the renderer without a human looking at the window.
  if (smokeTest) {
    const timeout = setTimeout(() => {
      console.error('SMOKE_FAIL timeout');
      app.exit(3);
    }, 20_000);
    window.webContents.once('did-finish-load', () => {
      void (async () => {
        try {
          // The UI now performs an async settings read before it can render the
          // shell, so poll briefly instead of sampling once on load.
          const deadline = Date.now() + 8_000;
          let result = { app: false, api: false, nav: 0, first: '' };
          while (Date.now() < deadline) {
            result = (await window.webContents.executeJavaScript(
              "({ app: Boolean(document.querySelector('.app')), api: Boolean(window.osmaRef), nav: document.querySelectorAll('.nav-item').length, first: document.querySelector('.nav-item span')?.textContent ?? '' })",
            )) as { app: boolean; api: boolean; nav: number; first: string };
            if (result.app && result.api && result.nav >= 4) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          // Settings load asynchronously and can switch the language after the
          // first paint; re-read once it has settled.
          await new Promise((resolve) => setTimeout(resolve, 800));
          result = (await window.webContents.executeJavaScript(
            "({ app: Boolean(document.querySelector('.app')), api: Boolean(window.osmaRef), nav: document.querySelectorAll('.nav-item').length, first: document.querySelector('.nav-item span')?.textContent ?? '' })",
          )) as { app: boolean; api: boolean; nav: number; first: string };
          // Regression guard: the room mode must be user-switchable even when
          // there is no tournament configured.
          const switchable = (await window.webContents.executeJavaScript(
            `(async () => {
               const button = document.querySelector('[data-testid="mode-configured"]');
               if (!button) return false;
               button.click();
               for (let index = 0; index < 20; index += 1) {
                 if (document.querySelector('[data-testid="configured-form"]')) return true;
                 await new Promise((resolve) => setTimeout(resolve, 100));
               }
               return false;
             })()`,
          )) as boolean;

          // Regression guard for the tournament editor: rounds own pools/flows.
          const tournamentsReady = (await window.webContents.executeJavaScript(
            `(async () => {
               const items = [...document.querySelectorAll('.nav-item')];
               items[2]?.click();
               let ready = false;
               for (let index = 0; index < 20; index += 1) {
                 await new Promise((resolve) => setTimeout(resolve, 100));
                 const text = document.body.textContent || '';
                 if (text.includes('轮次') || text.includes('赛事') || text.includes('Rounds') || text.includes('Tournaments')) {
                   ready = true;
                   break;
                 }
               }
               items[0]?.click();
               return ready;
             })()`,
          )) as boolean;

          if (result.app && result.api && result.nav >= 4 && switchable && tournamentsReady) {
            const screenshot = process.env['OSMAREF_SCREENSHOT'];
            if (screenshot) {
              const image = await window.webContents.capturePage();
              writeFileSync(screenshot, image.toPNG());
              console.log(`SMOKE_SCREENSHOT ${screenshot}`);
            }
            console.log(`SMOKE_OK nav=${result.nav} first=${result.first} switch=${switchable ? 1 : 0} tournaments=${tournamentsReady ? 1 : 0}`);
            clearTimeout(timeout);
            app.exit(0);
          } else {
            console.error(
              `SMOKE_FAIL ${JSON.stringify({ ...result, switchable, tournamentsReady })}`,
            );
            clearTimeout(timeout);
            app.exit(2);
          }
        } catch (error) {
          console.error('SMOKE_FAIL', error);
          clearTimeout(timeout);
          app.exit(2);
        }
      })();
    });
  }
}
