import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Settings } from '@osmaref/contracts';
import { zhCN } from './i18n/messages';

interface SettingsContextValue {
  settings: Settings;
  save: (patch: Partial<Settings>) => Promise<Settings>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider');
  return value;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    try {
      window.osmaRef.app.getSettings().then(setSettings).catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = useCallback(async (patch: Partial<Settings>) => {
    const next = await window.osmaRef.app.saveSettings(patch);
    setSettings(next);
    return next;
  }, []);

  const value = useMemo<SettingsContextValue | null>(
    () => (settings ? { settings, save } : null),
    [settings, save],
  );

  if (error) {
    const chinese = navigator.language.toLowerCase().startsWith('zh');
    return (
      <div className="page">
        <div className="banner warn" role="alert">
          <strong>
            {chinese ? zhCN['Settings could not be loaded.'] : 'Settings could not be loaded.'}
          </strong>
          <p>{error}</p>
          <button type="button" className="primary" onClick={load}>
            {chinese ? zhCN.Retry : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  if (!value) return null;

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}
