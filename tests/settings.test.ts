import { describe, expect, it } from 'vitest';
import { ACCENT_SETTINGS, DEFAULT_SETTINGS, SettingsPatchSchema } from '@osmaref/contracts';

describe('discord webhook presentation settings', () => {
  it('defaults every field to an empty string', () => {
    expect(DEFAULT_SETTINGS.discordAuthorImage).toBe('');
    expect(DEFAULT_SETTINGS.discordAuthorName).toBe('');
    expect(DEFAULT_SETTINGS.discordBottomImage).toBe('');
    expect(DEFAULT_SETTINGS.discordFooterIconUrl).toBe('');
    expect(DEFAULT_SETTINGS.discordFooterText).toBe('');
  });

  it('accepts empty and https image urls', () => {
    const parsed = SettingsPatchSchema.parse({
      discordAuthorImage: '',
      discordBottomImage: 'https://example.com/a.png',
    });

    expect(parsed.discordAuthorImage).toBe('');
    expect(parsed.discordBottomImage).toBe('https://example.com/a.png');
  });

  it('rejects image urls without https', () => {
    expect(
      SettingsPatchSchema.safeParse({ discordFooterIconUrl: 'http://example.com/a.png' })
        .success,
    ).toBe(false);
  });
});

describe('logging settings', () => {
  it('accepts every log level and rejects unknown ones', () => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      expect(SettingsPatchSchema.parse({ logLevel: level }).logLevel).toBe(level);
    }
    expect(SettingsPatchSchema.safeParse({ logLevel: 'verbose' }).success).toBe(false);
  });

  it('accepts the IRC message history switch and rejects non-booleans', () => {
    expect(SettingsPatchSchema.parse({ storeIrcMessageHistory: true }).storeIrcMessageHistory).toBe(
      true,
    );
    expect(SettingsPatchSchema.parse({ storeIrcMessageHistory: false }).storeIrcMessageHistory).toBe(
      false,
    );
    expect(SettingsPatchSchema.safeParse({ storeIrcMessageHistory: 'yes' }).success).toBe(false);
  });

  it('keeps IRC message history off by default', () => {
    expect(DEFAULT_SETTINGS.storeIrcMessageHistory).toBe(false);
    expect(DEFAULT_SETTINGS.logLevel).toBe('info');
  });
});

describe('appearance settings', () => {
  it('defaults theme to system and accent to pink', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect(DEFAULT_SETTINGS.accent).toBe('pink');
    expect(DEFAULT_SETTINGS.accentStatusbar).toBe(false);
  });

  it('accepts accentStatusbar boolean and rejects non-booleans', () => {
    expect(SettingsPatchSchema.parse({ accentStatusbar: true }).accentStatusbar).toBe(true);
    expect(SettingsPatchSchema.parse({ accentStatusbar: false }).accentStatusbar).toBe(false);
    expect(SettingsPatchSchema.safeParse({ accentStatusbar: 'yes' }).success).toBe(false);
  });

  it('accepts valid themes and rejects unknown ones', () => {
    for (const theme of ['system', 'dark', 'light'] as const) {
      expect(SettingsPatchSchema.parse({ theme }).theme).toBe(theme);
    }
    expect(SettingsPatchSchema.safeParse({ theme: 'sepia' }).success).toBe(false);
  });

  it('accepts every configured accent and rejects unknown ones', () => {
    for (const accent of ACCENT_SETTINGS) {
      expect(SettingsPatchSchema.parse({ accent }).accent).toBe(accent);
    }
    expect(SettingsPatchSchema.safeParse({ accent: 'red' }).success).toBe(false);
  });

  it('defaults incorrect slot warning to true and validates boolean patches', () => {
    expect(DEFAULT_SETTINGS.showIncorrectSlotWarning).toBe(true);
    expect(
      SettingsPatchSchema.parse({ showIncorrectSlotWarning: false }).showIncorrectSlotWarning,
    ).toBe(false);
    expect(
      SettingsPatchSchema.parse({ showIncorrectSlotWarning: true }).showIncorrectSlotWarning,
    ).toBe(true);
    expect(SettingsPatchSchema.safeParse({ showIncorrectSlotWarning: 'yes' }).success).toBe(false);
  });
});
