import { useEffect, useState } from 'react';
import {
  ACCENT_SETTINGS,
  DEFAULT_SETTINGS,
  resolveAccent,
  type AccentSetting,
  type LanguageSetting,
  type LogLevel,
  type Settings,
  type ThemeSetting,
  type UpdateChannel,
  type WinByRule,
} from '@osmaref/contracts';
import harmonyLicenseRaw from '@assets/HarmonyOS_Sans_SC/LICENSE.txt?raw';
import mdiLicenseRaw from '@assets/LICENSE-MDI?raw';
import osmaRefLicense from '@assets/LICENSE?raw';
import { ModBadge } from '../components/ModBadge';
import { ModSelector } from '../components/ModSelector';
import { useToast } from '../toast';
import { useUpdate } from '../update';
import { useModel } from '../useOsmaRef';
import { useSettings } from '../settings';
import { resolveLanguage, translate, useI18n } from '../i18n';
import { errorText } from '../errors';
import { Field, Modal, Section, formatBytes } from '../ui';

const harmonyLicense = (harmonyLicenseRaw.split('\u0000')[0] ?? '').trim();
const mdiLicense = mdiLicenseRaw.trim();

const ACCENT_LABELS: Record<AccentSetting, string> = {
  pink: 'Pink',
  purple: 'Purple',
  blue: 'Blue',
  green: 'Green',
  orange: 'Orange',
  teal: 'Teal',
  'quiet-light': 'Quiet Light',
};

export function SettingsPage() {
  const model = useModel();
  const { t } = useI18n();
  const toast = useToast();
  const {
    state: updateState,
    openDialog: openUpdateDialog,
    check: checkForUpdate,
    download: downloadUpdate,
    cancelDownload,
    install: installUpdate,
  } = useUpdate();
  const { settings: savedSettings, save: saveSettings } = useSettings();
  const [settings, setSettings] = useState<Settings>(savedSettings);
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [freemodOpen, setFreemodOpen] = useState(false);
  const [mplinkHelpOpen, setMplinkHelpOpen] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [licenseTab, setLicenseTab] = useState<'osmaref' | 'harmony' | 'mdi'>('osmaref');

  const update = updateState.update;
  const updateSupported = updateState.supported;
  const checking = updateState.status === 'checking';
  const downloading = updateState.status === 'downloading';
  const downloaded = updateState.status === 'downloaded';
  const progress = updateState.progress;
  const updateTotal = progress?.total || update?.size || 0;

  useEffect(() => {
    void (async () => {
      setVersion(await window.osmaRef.app.getVersion());
      await model.refreshAll();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patch = (key: keyof Settings, value: unknown) => {
    setSettings((previous) => ({ ...previous, [key]: value }));
  };

  const changeLogLevel = async (level: LogLevel) => {
    patch('logLevel', level);
    try {
      setSettings(await saveSettings({ logLevel: level }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const toggleStoreIrcHistory = async (checked: boolean) => {
    patch('storeIrcMessageHistory', checked);
    try {
      setSettings(await saveSettings({ storeIrcMessageHistory: checked }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const toggleIgnoreSystemProxy = async (checked: boolean) => {
    patch('ignoreSystemProxy', checked);
    try {
      setSettings(await saveSettings({ ignoreSystemProxy: checked }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const exportAllLogs = async () => {
    setBusy('export-logs');
    try {
      const path = await window.osmaRef.app.exportAllLogs();
      if (path) toast.success(t('exported logs to {path}', { path }));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const openLogsDir = async () => {
    try {
      await window.osmaRef.app.openLogsDir();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const clearRuntime = async () => {
    if (!window.confirm(t('Delete every stored runtime log? This cannot be undone.'))) return;
    setBusy('clear-runtime');
    try {
      await window.osmaRef.app.clearRuntimeLogs();
      await model.refreshLogs();
      toast.success(t('runtime logs cleared'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    try {
      const next = await saveSettings(settings);
      setSettings(next);
      toast.success(translate(resolveLanguage(next.language), 'settings saved'));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  /** Puts the hidden IRC endpoint section back on Bancho's official defaults. */
  const restoreIrcDefaults = async () => {
    try {
      const next = await saveSettings({
        ircHost: DEFAULT_SETTINGS.ircHost,
        ircPort: DEFAULT_SETTINGS.ircPort,
        ircUseTls: DEFAULT_SETTINGS.ircUseTls,
      });
      setSettings(next);
      toast.success(t('IRC settings restored'));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const restoreHubDefaults = async () => {
    try {
      const next = await saveSettings({
        hubBaseUrl: DEFAULT_SETTINGS.hubBaseUrl,
        chatWebsocketUrl: DEFAULT_SETTINGS.chatWebsocketUrl,
      });
      setSettings(next);
      toast.success(t('Referee Hub settings restored'));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const changeUpdateChannel = async (channel: UpdateChannel) => {
    patch('updateChannel', channel);
    try {
      setSettings(await saveSettings({ updateChannel: channel }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const checkUpdate = async () => {
    try {
      const result = await checkForUpdate();
      if (result.status === 'none') {
        toast.info(t('osmaRef is up to date'));
      } else if (result.status === 'unsupported') {
        toast.info(t('This build does not support updates'));
      }
    } catch {
      // The updater reports failures through `update_error`, which ToastProvider
      // already shows; a second toast here would repeat the same message.
    }
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <h1>{t('Settings')}</h1>
        </div>
        <button type="button" className="primary" onClick={() => void save()}>
          {t('Save settings')}
        </button>
      </header>

      <div className="card">
        <div className="form-grid">
          <Field label={t('Language')}>
            <select
              value={settings.language}
              onChange={(event) => patch('language', event.target.value as LanguageSetting)}
            >
              <option value="auto">{t('Auto')}</option>
              <option value="en">{t('English')}</option>
              <option value="zh-CN">{t('Simplified Chinese')}</option>
            </select>
          </Field>
        </div>
      </div>

      <Section title={t('Appearance')}>
        <div className="form-grid">
          <Field label={t('Theme')}>
            <select
              value={
                settings.theme === 'system' ||
                settings.theme === 'dark' ||
                settings.theme === 'light'
                  ? settings.theme
                  : 'dark'
              }
              onChange={(event) => patch('theme', event.target.value as ThemeSetting)}
            >
              <option value="system">{t('System')}</option>
              <option value="dark">{t('Dark')}</option>
              <option value="light">{t('Light')}</option>
            </select>
          </Field>
          <Field label={t('Accent color')}>
            <select
              value={resolveAccent(settings.accent)}
              onChange={(event) => patch('accent', event.target.value as AccentSetting)}
            >
              {ACCENT_SETTINGS.map((accent) => (
                <option key={accent} value={accent}>
                  {t(ACCENT_LABELS[accent])}
                </option>
              ))}
            </select>
          </Field>
          <label className="switch wide">
            <input
              type="checkbox"
              checked={settings.accentStatusbar}
              onChange={(event) => patch('accentStatusbar', event.target.checked)}
            />
            <span className="switch-track" />
            {t('Use accent color for status bar')}
          </label>
        </div>
      </Section>

      <Section title={t('Match results')}>
        <div className="row-actions">
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.autoFetchMplinkScores}
              onChange={(event) => patch('autoFetchMplinkScores', event.target.checked)}
            />
            <span className="switch-track" />
            {t('Fetch missing scores from mplink automatically')}
          </label>
          <button
            type="button"
            className="ghost small help-button"
            title={t('Help')}
            aria-label={t('Help')}
            onClick={() => setMplinkHelpOpen(true)}
          >
            ?
          </button>
        </div>
      </Section>

      <Section title={t('Chat panel')}>
        <div className="form-grid">
          <Field label={t('Font family')}>
            <input
              value={settings.chatFontFamily}
              onChange={(event) => patch('chatFontFamily', event.target.value)}
            />
          </Field>
          <Field label={t('Font size')}>
            <input
              type="number"
              min={9}
              max={28}
              step={1}
              value={settings.chatFontSize}
              onChange={(event) =>
                patch('chatFontSize', Number(event.target.value) || 13)
              }
            />
          </Field>
          <Field label={t('Line height')}>
            <input
              type="number"
              min={1}
              max={2.4}
              step={0.05}
              value={settings.chatLineHeight}
              onChange={(event) =>
                patch('chatLineHeight', Number(event.target.value) || 1.35)
              }
            />
          </Field>
          <label className="switch wide">
            <input
              type="checkbox"
              checked={settings.showIncorrectSlotWarning}
              onChange={(event) => patch('showIncorrectSlotWarning', event.target.checked)}
            />
            <span className="switch-track" />
            {t('Show incorrect slot warning')}
          </label>
        </div>
      </Section>

      <Section
        title={t('Freemod mods')}
        actions={<span className="muted small">{t('Only applies on lazer')}</span>}
      >
        <div className="settings-mod-row">
          <div className="mod-chips">
            {settings.freemodMods.required.length === 0 && settings.freemodMods.allowed.length === 0 ? (
              <span className="mod-chip">NM</span>
            ) : (
              <>
                {settings.freemodMods.required.map((mod) => (
                  <ModBadge key={`required-${mod}`} mod={mod} variant="required" />
                ))}
                {settings.freemodMods.allowed.map((mod) => (
                  <ModBadge key={`allowed-${mod}`} mod={mod} variant="allowed" />
                ))}
              </>
            )}
          </div>
          <button
            type="button"
            className="ghost small"
            onClick={() => setFreemodOpen(true)}
          >
            {t('Edit')}
          </button>
        </div>
      </Section>

      <WinBySection />

      <Section title={t('Network')}>
        <label className="switch">
          <input
            type="checkbox"
            checked={settings.ignoreSystemProxy}
            onChange={(event) => void toggleIgnoreSystemProxy(event.target.checked)}
          />
          <span className="switch-track" />
          {t('Ignore system proxy')}
        </label>
      </Section>

        <Section
          title={t('IRC')}
          actions={
            <button type="button" className="ghost small" onClick={() => void restoreIrcDefaults()}>
              {t('Restore defaults')}
            </button>
          }
        >
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.storeIrcMessageHistory}
              onChange={(event) => void toggleStoreIrcHistory(event.target.checked)}
            />
            <span className="switch-track" />
            {t('Save IRC chat')}
          </label>
          <details className="advanced-settings">
            <summary>{t('Advanced IRC settings')}</summary>
            <div className="form-grid">
              <Field label={t('Host')}>
                <input value={settings.ircHost} onChange={(event) => patch('ircHost', event.target.value)} />
              </Field>
              <Field label={t('Port')}>
                <input
                  type="number"
                  value={settings.ircPort}
                  onChange={(event) => patch('ircPort', Number(event.target.value))}
                />
              </Field>
              <Field label={t('Use TLS')}>
                <span className="switch">
                  <input
                    type="checkbox"
                    checked={settings.ircUseTls}
                    onChange={(event) => patch('ircUseTls', event.target.checked)}
                  />
                  <span className="switch-track" />
                </span>
              </Field>
              <Field label={t('Connect on startup')}>
                <span className="switch">
                  <input
                    type="checkbox"
                    checked={settings.ircAutoConnect}
                    onChange={(event) => patch('ircAutoConnect', event.target.checked)}
                  />
                  <span className="switch-track" />
                </span>
              </Field>
              <Field label={t('Default channels')}>
                <input
                  value={settings.ircDefaultChannels.join(', ')}
                  onChange={(event) =>
                    patch(
                      'ircDefaultChannels',
                      event.target.value
                        .split(',')
                        .map((channel) => channel.trim())
                        .filter(Boolean),
                    )
                  }
                />
              </Field>
            </div>
            <div className="row-actions">
              <button
                type="button"
                className="ghost small"
                onClick={() =>
                  void window.osmaRef.app.openExternal('https://osu.ppy.sh/home/account/edit#legacy-api')
                }
              >
                {t('Open IRC password page')}
              </button>
            </div>
          </details>
        </Section>

      <Section title={t('Referee Hub')}>
        <details className="advanced-settings">
          <summary>{t('Advanced Referee Hub settings')}</summary>
          <div className="form-grid">
            <Field label={t('Base URL')} wide>
              <input
                value={settings.hubBaseUrl}
                onChange={(event) => patch('hubBaseUrl', event.target.value)}
              />
            </Field>
            <Field label={t('Chat WebSocket URL')} wide>
              <input
                value={settings.chatWebsocketUrl}
                onChange={(event) => patch('chatWebsocketUrl', event.target.value)}
              />
            </Field>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="ghost small"
              onClick={() => void restoreHubDefaults()}
            >
              {t('Restore defaults')}
            </button>
          </div>
        </details>
      </Section>

      <Section title={t('Discord webhook')}>
        <div className="form-grid">
          <Field label={t('Author image')} wide>
            <input
              value={settings.discordAuthorImage}
              onChange={(event) => patch('discordAuthorImage', event.target.value)}
            />
          </Field>
          <Field label={t('Author name')}>
            <input
              value={settings.discordAuthorName}
              onChange={(event) => patch('discordAuthorName', event.target.value)}
            />
          </Field>
          <Field label={t('Bottom image')} wide>
            <input
              value={settings.discordBottomImage}
              onChange={(event) => patch('discordBottomImage', event.target.value)}
            />
          </Field>
          <Field label={t('Footer icon')} wide>
            <input
              value={settings.discordFooterIconUrl}
              onChange={(event) => patch('discordFooterIconUrl', event.target.value)}
            />
          </Field>
          <Field label={t('Footer text')} wide>
            <input
              value={settings.discordFooterText}
              onChange={(event) => patch('discordFooterText', event.target.value)}
            />
          </Field>
        </div>
      </Section>

      <Section
        title={t('Logs')}
        actions={
          <>
            <button
              type="button"
              className="primary small"
              disabled={busy !== null}
              onClick={() => void exportAllLogs()}
            >
              {t('Export logs')}
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={busy !== null}
              onClick={() => void openLogsDir()}
            >
              {t('Open folder')}
            </button>
            <button
              type="button"
              className="ghost small danger"
              disabled={busy !== null || model.logs.length === 0}
              onClick={() => void clearRuntime()}
            >
              {t('Clear runtime logs')}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <Field label={t('Minimum logging level')}>
            <select
              value={settings.logLevel}
              onChange={(event) => void changeLogLevel(event.target.value as LogLevel)}
            >
              <option value="debug">{t('Debug')}</option>
              <option value="info">{t('Info')}</option>
              <option value="warn">{t('Warn')}</option>
              <option value="error">{t('Error')}</option>
            </select>
          </Field>
        </div>
      </Section>

      <Section title={t('About')}>
        {version ? (
          <p className="about-version">
            <a href="https://github.com/ApigeonAPE/osmaRef" target="_blank" rel="noopener noreferrer">
              osmaRef
            </a> {`${version}`}
          </p>
        ) : null}
        <p className="about-version">
          by <a href="https://osu.ppy.sh/users/32541500" target="_blank" rel="noopener noreferrer">
            A-pigeon
          </a>
        </p>
        {update ? (
          <div className="update-status">
            <div className="update-offer">
              <span className="update-offer-version">{`v${update.version}`}</span>
              {updateTotal > 0 ? (
                <span className="update-offer-size">
                  {downloading && progress && progress.total > 0
                    ? `${formatBytes(progress.transferred)} / ${formatBytes(progress.total)}`
                    : formatBytes(updateTotal)}
                </span>
              ) : null}
            </div>
            {downloading ? (
              <div className="update-progress">
                <span>{`${Math.round(progress?.percent ?? 0)}%`}</span>
                <div className="update-progress-track">
                  <div
                    className="update-progress-fill"
                    style={{ width: `${progress?.percent ?? 0}%` }}
                  />
                </div>
                <button
                  type="button"
                  className="ghost small danger"
                  onClick={() => void cancelDownload()}
                >
                  {t('Stop')}
                </button>
              </div>
            ) : downloaded ? (
              <button
                type="button"
                className="primary small"
                onClick={() => void installUpdate()}
              >
                {t('Restart to install')}
              </button>
            ) : (
              <div className="row-actions">
                {update.notes ? (
                  <button type="button" className="ghost small" onClick={openUpdateDialog}>
                    {t('Details')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="primary small"
                  disabled={checking}
                  onClick={() => void downloadUpdate()}
                >
                  {t('Download')}
                </button>
              </div>
            )}
          </div>
        ) : null}
        <div className="row-actions">
          {updateSupported ? (
            <select
              className="update-channel"
              value={settings.updateChannel}
              disabled={checking || downloading}
              onChange={(event) => void changeUpdateChannel(event.target.value as UpdateChannel)}
            >
              <option value="release">{t('Release')}</option>
              <option value="preview">{t('Preview')}</option>
            </select>
          ) : null}
          {updateSupported ? (
            <button
              type="button"
              className="ghost"
              disabled={checking || downloading}
              onClick={() => void checkUpdate()}
            >
              {checking ? t('Checking…') : t('Check for updates')}
            </button>
          ) : null}
          <button type="button" className="ghost" onClick={() => setLicenseOpen(true)}>
            {t('View licenses')}
          </button>
        </div>
      </Section>

      {mplinkHelpOpen ? (
        <Modal
          title={t('Fetch missing scores from mplink automatically')}
          onClose={() => setMplinkHelpOpen(false)}
          footer={
            <button type="button" className="primary" onClick={() => setMplinkHelpOpen(false)}>
              {t('Done')}
            </button>
          }
        >
          <p>
            {t(
              'When the match room reports missing scores, osmaRef tries to fetch them from the mplink. On a slow network this can take about 30s and delay the following matches.',
            )}
          </p>
          <p>
            {t(
              'Disabling it makes osmaRef skip this step and continue with the score processing. Automatic scores may then be wrong.',
            )}
          </p>
          <p>{t('Choose carefully.')}</p>
        </Modal>
      ) : null}

      {freemodOpen ? (
        <Modal
          title={t('Freemod mods')}
          onClose={() => setFreemodOpen(false)}
          footer={
            <button type="button" className="primary" onClick={() => setFreemodOpen(false)}>
              {t('Done')}
            </button>
          }
        >
          <ModSelector
            required={settings.freemodMods.required}
            allowed={settings.freemodMods.allowed}
            freemod={false}
            freestyle={false}
            showFreeToggle={false}
            onChange={(next) =>
              patch('freemodMods', { required: next.required, allowed: next.allowed })
            }
          />
        </Modal>
      ) : null}

      {licenseOpen ? (
        <Modal title={t('Licenses')} onClose={() => setLicenseOpen(false)}>
          <div className="license-tabs">
            <button
              type="button"
              className={`ghost small${licenseTab === 'osmaref' ? ' active' : ''}`}
              onClick={() => setLicenseTab('osmaref')}
            >
              osmaRef
            </button>
            <button
              type="button"
              className={`ghost small${licenseTab === 'harmony' ? ' active' : ''}`}
              onClick={() => setLicenseTab('harmony')}
            >
              HarmonyOS Sans SC
            </button>
            <button
              type="button"
              className={`ghost small${licenseTab === 'mdi' ? ' active' : ''}`}
              onClick={() => setLicenseTab('mdi')}
            >
              Material Symbols
            </button>
          </div>
          <pre className="license-text">
            {licenseTab === 'harmony'
              ? harmonyLicense
              : licenseTab === 'mdi'
                ? mdiLicense
                : osmaRefLicense}
          </pre>
        </Modal>
      ) : null}
    </div>
  );
}

function WinBySection() {
  const { t } = useI18n();
  const [rules, setRules] = useState<WinByRule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = async () => {
    setRules(await window.osmaRef.winby.list());
  };

  useEffect(() => {
    void refresh().catch((cause: unknown) => setError(errorText(cause)));
  }, []);

  const importRule = async () => {
    setBusy('import');
    setError(null);
    try {
      const rule = await window.osmaRef.winby.importFile();
      if (rule) await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const exportRule = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await window.osmaRef.winby.exportFile(id);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const removeRule = async (rule: WinByRule) => {
    if (
      !window.confirm(
        t('Delete this rule? Matches using it fall back to the built-in rule.'),
      )
    ) {
      return;
    }
    setBusy(rule.id);
    setError(null);
    try {
      setRules(await window.osmaRef.winby.remove(rule.id));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title={t('Win-by rules')}
      actions={
        <button
          type="button"
          className="ghost small"
          disabled={busy !== null}
          onClick={() => void importRule()}
        >
          {t('Import')}
        </button>
      }
    >
      <div className="win-by-rules">
        {rules.map((rule) => (
          <div className="settings-mod-row" key={rule.id}>
            <span>{rule.name}</span>
            <div className="row-actions">
              <button
                type="button"
                className="ghost small"
                disabled={busy !== null}
                onClick={() => void exportRule(rule.id)}
              >
                {t('Export')}
              </button>
              {rule.builtIn ? null : (
                <button
                  type="button"
                  className="ghost small danger"
                  disabled={busy !== null}
                  onClick={() => void removeRule(rule)}
                >
                  {t('Delete')}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {error ? <div className="banner error">{error}</div> : null}
    </Section>
  );
}
