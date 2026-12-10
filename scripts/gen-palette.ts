import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as radix from '@radix-ui/colors';
import { ACCENT_SETTINGS } from '../packages/contracts/src/ipc';

const BASE_FAMILIES = ['mauve', 'red', 'blue', 'green', 'amber'] as const;
// `quiet-light` is a custom non-Radix accent defined directly in themes/accents.css.
const NON_RADIX_ACCENTS = new Set<string>(['quiet-light']);
const FAMILIES = Array.from(
  new Set<string>([
    ...BASE_FAMILIES,
    ...ACCENT_SETTINGS.filter((accent) => !NON_RADIX_ACCENTS.has(accent)),
  ]),
);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'apps/desktop/src/renderer/src/styles/palette.css');

type ScaleMap = Record<string, string>;
const scales = radix as unknown as Record<string, ScaleMap>;

function toCssVarName(prefix: string, key: string): string {
  // e.g. mauve1 -> --dark-mauve-1, mauveA1 -> --dark-mauve-a1
  const match = /^([a-z]+)(A?)(\d+)$/.exec(key);
  if (!match) {
    throw new Error(`Unexpected Radix color key: ${key}`);
  }
  const [, family, alpha, step] = match;
  const suffix = alpha ? `a${step}` : step;
  return prefix ? `--${prefix}-${family}-${suffix}` : `--${family}-${suffix}`;
}

function formatVars(scale: ScaleMap | undefined, prefix: string, indent: string): string[] {
  if (!scale) return [];
  return Object.entries(scale).map(([key, value]) => `${indent}${toCssVarName(prefix, key)}: ${value};`);
}

function generatePalette(): string {
  const lines: string[] = [
    '/*',
    ' * GENERATED FILE - DO NOT EDIT BY HAND.',
    ' * Source: @radix-ui/colors + ACCENT_SETTINGS in packages/contracts/src/ipc.ts',
    ' * Regenerate with: npm run gen:palette',
    ' */',
    '',
    ':root {',
  ];

  for (const family of FAMILIES) {
    lines.push(...formatVars(scales[`${family}Dark`], 'dark', '  '));
    lines.push(...formatVars(scales[`${family}DarkA`], 'dark', '  '));
  }
  lines.push(...formatVars(scales.blackA, '', '  '));
  lines.push(...formatVars(scales.whiteA, '', '  '));
  lines.push('}', '');

  lines.push('@supports (color: color(display-p3 1 1 1)) {');
  lines.push('  @media (color-gamut: p3) {');
  lines.push('    :root {');
  for (const family of FAMILIES) {
    lines.push(...formatVars(scales[`${family}DarkP3`], 'dark', '      '));
    lines.push(...formatVars(scales[`${family}DarkP3A`], 'dark', '      '));
  }
  lines.push(...formatVars(scales.blackP3A, '', '      '));
  lines.push(...formatVars(scales.whiteP3A, '', '      '));
  lines.push('    }');
  lines.push('  }');
  lines.push('}', '');

  lines.push("[data-theme='light'] {");
  for (const family of FAMILIES) {
    lines.push(...formatVars(scales[family], 'light', '  '));
    lines.push(...formatVars(scales[`${family}A`], 'light', '  '));
  }
  lines.push('}', '');

  lines.push('@supports (color: color(display-p3 1 1 1)) {');
  lines.push('  @media (color-gamut: p3) {');
  lines.push("    [data-theme='light'] {");
  for (const family of FAMILIES) {
    lines.push(...formatVars(scales[`${family}P3`], 'light', '      '));
    lines.push(...formatVars(scales[`${family}P3A`], 'light', '      '));
  }
  lines.push('    }');
  lines.push('  }');
  lines.push('}', '');

  return lines.join('\n');
}

const checkMode = process.argv.includes('--check');
const generated = generatePalette();

if (checkMode) {
  if (!existsSync(OUTPUT_PATH)) {
    console.error(`Missing ${OUTPUT_PATH}. Run "npm run gen:palette".`);
    process.exit(1);
  }
  const existing = readFileSync(OUTPUT_PATH, 'utf8').replace(/\r\n/g, '\n');
  if (existing !== generated) {
    console.error(
      'palette.css is out of date with @radix-ui/colors or ACCENT_SETTINGS. Run "npm run gen:palette".',
    );
    process.exit(1);
  }
} else {
  writeFileSync(OUTPUT_PATH, generated, 'utf8');
  console.log(`Generated ${OUTPUT_PATH}`);
}
