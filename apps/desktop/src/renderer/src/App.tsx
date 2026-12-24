import { useEffect, useState } from 'react';
import { ModelProvider, useModel } from './useOsmaRef';
import { I18nProvider, useI18n } from './i18n';
import { SettingsProvider } from './settings';
import { ThemeProvider } from './theme';
import { ToastProvider } from './toast';
import { UpdateProvider, useUpdate } from './update';
import { UpdateDialog } from './UpdateDialog';
import { Icon } from './components/Icon';
import { TournamentsPage } from './pages/TournamentsPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { CreateRoomPage } from './pages/CreateRoomPage';
import { LogsPage } from './pages/LogsPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import type { ConnectionKind } from '@osmaref/contracts';

type Page = 'create' | 'workbench' | 'tournaments' | 'logs' | 'login' | 'settings';

const NAV: { id: Page; label: string }[] = [
  { id: 'create', label: 'Create room' },
  { id: 'workbench', label: 'Workbench' },
  { id: 'tournaments', label: 'Tournaments' },
  { id: 'logs', label: 'Lobby logs' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  return (
    <SettingsProvider>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <UpdateProvider>
              <ModelProvider>
                <Shell />
              </ModelProvider>
              <UpdateDialog />
            </UpdateProvider>
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </SettingsProvider>
  );
}

function Shell() {
  const { t } = useI18n();
  const [page, setPage] = useState<Page>('create');
  const [sessionId, setSessionId] = useState<string | null>(null);

  return (
    <div className={`app${page === 'workbench' ? ' workbench-mode' : ''}`}>
      {page !== 'workbench' ? (
        <aside className="sidebar">
          <div className="brand">osmaRef</div>

          <nav className="nav">
            {NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-item${page === item.id ? ' active' : ''}`}
                onClick={() => setPage(item.id)}
              >
                {t(item.label)}
              </button>
            ))}
          </nav>

          <div className="sidebar-status">
            <StatusRow kind="irc" label="IRC (stable)" />
            <StatusRow kind="referee_hub" label="Referee Hub (lazer)" />
            <StatusRow kind="chat" label="Chat (osu!web)" />
          </div>

          <SidebarUpdate />

          <SidebarUser onOpen={() => setPage('login')} />
        </aside>
      ) : null}

      <main className="main">
        {page === 'create' ? (
          <CreateRoomPage
            onCreated={(created) => {
              setSessionId(created);
              setPage('workbench');
            }}
          />
        ) : null}
        {page === 'workbench' ? (
          <WorkbenchPage
            sessionId={sessionId}
            onSessionChange={setSessionId}
            onBack={() => setPage('create')}
          />
        ) : null}
        {page === 'tournaments' ? <TournamentsPage /> : null}
        {page === 'logs' ? <LogsPage /> : null}
        {page === 'login' ? <LoginPage /> : null}
        {page === 'settings' ? <SettingsPage /> : null}
      </main>
    </div>
  );
}

function SidebarUpdate() {
  const { state, openDialog } = useUpdate();
  const { t } = useI18n();

  if (!state.update || (state.status !== 'downloading' && state.status !== 'downloaded')) {
    return null;
  }

  const percent = state.progress?.percent ?? 0;
  const ready = state.status === 'downloaded';

  return (
    <button
      type="button"
      className={`sidebar-update${ready ? ' ready' : ''}`}
      onClick={openDialog}
    >
      <span className="sidebar-update-head">
        <span className="sidebar-update-title">
          {ready ? `v${state.update.version}` : t('Downloading update')}
        </span>
        <span className="sidebar-update-meta">
          {ready ? t('Restart to install') : `${Math.round(percent)}%`}
        </span>
      </span>
      {ready ? null : (
        <span className="update-progress-track">
          <span className="update-progress-fill" style={{ width: `${percent}%` }} />
        </span>
      )}
    </button>
  );
}

function SidebarUser({ onOpen }: { onOpen: () => void }) {
  const model = useModel();
  const { t } = useI18n();
  const user = model.state?.user ?? null;
  const avatarSrc = user ? (user.avatarUrl || `https://a.ppy.sh/${user.userId}`) : null;
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarSrc]);

  return (
    <button
      type="button"
      className="sidebar-user"
      onClick={onOpen}
      title={user?.username ?? t('Login')}
    >
      {user ? (
        <>
          {avatarFailed || !avatarSrc ? (
            <span className="sidebar-avatar sidebar-avatar-fallback" aria-hidden="true">
              <Icon name="person" size="sm" filled />
            </span>
          ) : (
            <img
              key={avatarSrc}
              className="sidebar-avatar"
              src={avatarSrc}
              alt=""
              onError={() => setAvatarFailed(true)}
            />
          )}
          <strong>{user.username}</strong>
        </>
      ) : (
        <span className="sidebar-login">{t('Login')}</span>
      )}
    </button>
  );
}

function StatusRow({ kind, label }: { kind: ConnectionKind; label: string }) {
  const model = useModel();
  const { t } = useI18n();
  const status = model.state?.connections.find((entry) => entry.kind === kind);
  const state = status?.status ?? 'disconnected';
  return (
    <div className="status-row" title={status?.detail ?? undefined}>
      <span className={`dot ${state}`} />
      <span>{t(label)}</span>
      <span className="muted small status-text">{t(state)}</span>
    </div>
  );
}