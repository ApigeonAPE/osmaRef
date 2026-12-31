import { useEffect, useState } from 'react';
import type { MayumiSessionStatus } from '@osmaref/contracts';
import { useToast } from '../toast';
import { useModel } from '../useOsmaRef';
import { useSettings } from '../settings';
import { useI18n } from '../i18n';
import { errorText } from '../errors';
import { Icon } from '../components/Icon';
import { Section, Field } from '../ui';

/**
 * Account page: the osu! OAuth avatar and the Bancho IRC credential pair.
 *
 * Advanced IRC endpoints, the Referee Hub and everything else stay in Settings.
 */
export function LoginPage() {
  const model = useModel();
  const { t } = useI18n();
  const toast = useToast();
  const { settings, save } = useSettings();
  const [username, setUsername] = useState(settings.ircUsername);
  const [password, setPassword] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [busy, setBusy] = useState<
    | 'authorize'
    | 'logout'
    | 'irc'
    | 'irc-logout'
    | 'hub'
    | 'chat'
    | 'mayumi'
    | 'mayumi-logout'
    | null
  >(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [mayumiStatus, setMayumiStatus] = useState<
    MayumiSessionStatus | null | undefined
  >(undefined);

  const user = model.state?.user ?? null;
  const avatarSrc = user ? (user.avatarUrl || `https://a.ppy.sh/${user.userId}`) : null;
  const ircConnected =
    model.state?.connections.find((entry) => entry.kind === 'irc')?.status === 'connected';
  const authorized = Boolean(model.serverStatus?.authenticated);

  useEffect(() => {
    void (async () => {
      setHasPassword(await window.osmaRef.app.hasIrcPassword());
      void window.osmaRef.mayumi
        .status()
        .then(setMayumiStatus)
        .catch(() => setMayumiStatus(null));
      await model.refreshAll();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarSrc]);

  const authorize = async () => {
    setBusy('authorize');
    try {
      await window.osmaRef.auth.login();
      await model.refreshAll();
      toast.success(t('login done'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const logout = async () => {
    setBusy('logout');
    try {
      await window.osmaRef.auth.logout();
      await model.refreshAll();
      toast.success(t('logged out'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    const name = username.trim();
    if (!name || (!password && !hasPassword)) return;
    setBusy('irc');
    try {
      await save({ ircUsername: name });
      await window.osmaRef.connection.connectIrc({
        username: name,
        password: password || undefined,
      });
      setPassword('');
      setHasPassword(await window.osmaRef.app.hasIrcPassword());
      await model.refreshAll();
      toast.success(t('IRC connected'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const logoutIrc = async () => {
    setBusy('irc-logout');
    try {
      await window.osmaRef.connection.disconnect('irc');
      await window.osmaRef.app.clearIrcPassword();
      setPassword('');
      setHasPassword(false);
      await model.refreshAll();
      toast.success(t('IRC logged out'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const reconnectHub = async () => {
    setBusy('hub');
    try {
      await window.osmaRef.connection.disconnect('referee_hub');
      const state = await window.osmaRef.connection.connectHub();
      await model.refreshAll();
      const hub = state.connections.find((entry) => entry.kind === 'referee_hub');
      // Connection is disabled until the client can request multiplayer.write_manage.
      if (hub?.status !== 'connected') return;
      toast.success(t('Referee Hub reconnected'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const reconnectChat = async () => {
    setBusy('chat');
    try {
      await window.osmaRef.connection.disconnect('chat');
      const state = await window.osmaRef.connection.connectHub();
      await model.refreshAll();
      const chat = state.connections.find((entry) => entry.kind === 'chat');
      // Connection is disabled until the client can request multiplayer.write_manage.
      if (chat?.status !== 'connected') return;
      toast.success(t('Chat reconnected'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const loginMayumi = async () => {
    setBusy('mayumi');
    try {
      setMayumiStatus(await window.osmaRef.mayumi.login());
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const logoutMayumi = async () => {
    setBusy('mayumi-logout');
    try {
      setMayumiStatus(await window.osmaRef.mayumi.logout());
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  if (!settings) return <div className="page">{t('loading settings…')}</div>;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t('Login')}</h1>
        </div>
      </header>

            
      <Section title={t('OAuth')}>
        <div className="login-row login-oauth">
          <div className="login-identity">
            <div className="login-avatar" title={user?.username ?? undefined}>
              {user && avatarSrc && !avatarFailed ? (
                <img
                  key={avatarSrc}
                  src={avatarSrc}
                  alt={user.username}
                  onError={() => setAvatarFailed(true)}
                />
              ) : (
                <Icon name="person" size="lg" filled className="login-avatar-fallback" />
              )}
            </div>
            {user ? <span className="login-username">{user.username}</span> : null}
          </div>
          <button
            type="button"
            className="ghost"
            disabled={busy !== null}
            onClick={() => void (user ? logout() : authorize())}
          >
            {busy === 'authorize'
              ? t('waiting for browser…')
              : busy === 'logout'
                ? '…'
                : user
                  ? t('Log out')
                  : t('Authorize with osu!')}
          </button>
        </div>
      </Section>

      <Section title={t('IRC')}>
        <form
          className="login-row login-irc"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <Field label={t('Username')}>
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t('Your osu! username')}
              autoComplete="username"
              disabled={busy !== null}
            />
          </Field>
          <Field label={t('IRC password')}>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={hasPassword ? t('password saved') : undefined}
              autoComplete="current-password"
              disabled={busy !== null}
            />
          </Field>
          <div className="login-irc-actions">
            {ircConnected || hasPassword ? (
              <button
                type="button"
                className="ghost"
                disabled={busy !== null}
                onClick={() => void logoutIrc()}
              >
                {busy === 'irc-logout' ? '…' : t('Log out')}
              </button>
            ) : null}
            <button
              type="submit"
              className="ghost"
              disabled={busy !== null || !username.trim() || (!password && !hasPassword)}
            >
              {busy === 'irc' ? t('connecting') : ircConnected ? t('Reconnect') : t('Connect')}
            </button>
          </div>
        </form>
      </Section>

      <Section title={t('API')}>
        <div className="login-row login-api">
          <span className="login-api-status">
            <span className={`dot${authorized ? ' connected' : ''}`} />
            {authorized ? t('authorized') : t('not authorized')}
          </span>
          <div className="login-api-actions">
            <button
              type="button"
              className="ghost small"
              disabled={!authorized || busy !== null}
              onClick={() => void reconnectHub()}
            >
              {busy === 'hub' ? '…' : t('Reconnect Referee Hub')}
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={!authorized || busy !== null}
              onClick={() => void reconnectChat()}
            >
              {busy === 'chat' ? '…' : t('Reconnect Chat')}
            </button>
          </div>
        </div>
      </Section>

      <Section title={t('Mayumi')}>
        <div className="login-row login-api">
          <span className="login-api-status">
            <span className={`dot${mayumiStatus?.authenticated ? ' connected' : ''}`} />
            {mayumiStatus === undefined
              ? t('loading Mayumi…')
              : mayumiStatus?.authenticated
                ? mayumiStatus.expiresAt
                  ? t('{username} (valid until {date})', {
                      username: mayumiStatus.username ?? t('authorized'),
                      date: formatExpiry(mayumiStatus.expiresAt),
                    })
                  : (mayumiStatus.username ?? t('authorized'))
                : t('Sign in to Mayumi in the popup window')}
          </span>
          <button
            type="button"
            className="ghost"
            disabled={busy !== null || mayumiStatus === undefined}
            onClick={() => void (mayumiStatus?.authenticated ? logoutMayumi() : loginMayumi())}
          >
            {busy === 'mayumi'
              ? t('waiting for browser…')
              : busy === 'mayumi-logout'
                ? '…'
                : mayumiStatus === undefined
                  ? '…'
                  : mayumiStatus?.authenticated
                    ? t('Log out')
                    : t('Login')}
          </button>
        </div>
      </Section>
    </div>
  );
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}
