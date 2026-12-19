import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import type { LanguageSetting } from '@osmaref/contracts';
import { zhCN } from './messages';
import { useSettings } from '../settings';

export type ResolvedLanguage = 'en' | 'zh-CN';

type Params = Record<string, string | number>;

export interface I18n {
  language: ResolvedLanguage;
  setting: LanguageSetting;
  t: (source: string, params?: Params) => string;
}

const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const setting = settings.language;

  const language = useMemo<ResolvedLanguage>(() => resolveLanguage(setting), [setting]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dataset.language = language;
  }, [language]);

  const t = useCallback(
    (source: string, params?: Params) => translate(language, source, params),
    [language],
  );

  const value = useMemo<I18n>(
    () => ({ language, setting, t }),
    [language, setting, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function translate(
  language: ResolvedLanguage,
  source: string,
  params?: Params,
): string {
  const template = language === 'zh-CN' ? zhCN[source] ?? source : source;
  return interpolate(template, params);
}

export function resolveLanguage(setting: LanguageSetting): ResolvedLanguage {
  if (setting === 'zh-CN') return 'zh-CN';
  if (setting === 'en') return 'en';
  const candidates =
    typeof navigator === 'undefined'
      ? []
      : [...(navigator.languages ?? []), navigator.language ?? ''];
  return candidates.some((value) => value.toLowerCase().startsWith('zh')) ? 'zh-CN' : 'en';
}

export function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
    return String(params[key]);
  });
}