import { describe, expect, it } from 'vitest';
import { ACCENT_SETTINGS, resolveAccent, resolveTheme } from '@osmaref/contracts';

describe('resolveTheme', () => {
  it('resolves system preference when theme is system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('keeps explicit dark and light regardless of system preference', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('falls back to dark for invalid theme values', () => {
    expect(resolveTheme('sepia', false)).toBe('dark');
    expect(resolveTheme(undefined, false)).toBe('dark');
    expect(resolveTheme(null, true)).toBe('dark');
  });
});

describe('resolveAccent', () => {
  it('accepts every configured accent setting', () => {
    for (const accent of ACCENT_SETTINGS) {
      expect(resolveAccent(accent)).toBe(accent);
    }
  });

  it('falls back to pink for invalid accent values', () => {
    expect(resolveAccent('red')).toBe('pink');
    expect(resolveAccent('unknown')).toBe('pink');
    expect(resolveAccent(undefined)).toBe('pink');
  });
});
