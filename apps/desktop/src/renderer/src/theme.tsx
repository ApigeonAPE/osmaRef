import { useEffect, useState, type ReactNode } from 'react';
import { resolveAccent, resolveTheme } from '@osmaref/contracts';
import { useSettings } from './settings';

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

function readSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(readSystemPrefersDark);

  useEffect(() => {
    if (settings.theme !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const media = window.matchMedia(DARK_MEDIA_QUERY);
    setSystemPrefersDark(media.matches);

    const onChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
    };
  }, [settings.theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolveTheme(settings.theme, systemPrefersDark);
    const accent = resolveAccent(settings.accent);
    if (accent === 'pink') {
      delete root.dataset.accent;
    } else {
      root.dataset.accent = accent;
    }
    if (settings.accentStatusbar) {
      root.dataset.accentStatusbar = 'true';
    } else {
      delete root.dataset.accentStatusbar;
    }
  }, [settings.theme, settings.accent, settings.accentStatusbar, systemPrefersDark]);

  return <>{children}</>;
}
