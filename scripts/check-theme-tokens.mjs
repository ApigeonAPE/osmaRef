import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STYLES_DIR = resolve(REPO_ROOT, 'apps/desktop/src/renderer/src/styles');

const FORBIDDEN_PALETTE_PREFIXES = [
  '--dark-',
  '--light-',
  '--mauve-',
  '--pink-',
  '--purple-',
  '--red-',
  '--blue-',
  '--green-',
  '--amber-',
  '--orange-',
  '--teal-',
  '--black-',
  '--white-',
];

function collectCssFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCssFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      results.push(full);
    }
  }
  return results.sort();
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function extractDefs(css) {
  const defs = [];
  const clean = stripComments(css);
  const re = /(--[a-z0-9-]+)\s*:/g;
  let match;
  while ((match = re.exec(clean)) !== null) {
    defs.push(match[1]);
  }
  return defs;
}

const files = collectCssFiles(STYLES_DIR);
const definedVars = new Set();

for (const file of files) {
  const content = readFileSync(file, 'utf8');
  for (const def of extractDefs(content)) {
    definedVars.add(def);
  }
}

let hasError = false;
function report(file, line, message) {
  const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
  console.error(`${rel}:${line}: ${message}`);
  hasError = true;
}

// 1. Check component CSS files for forbidden palette refs and undefined variables.
const exempt = new Set([
  'palette.css',
  'themes/dark.css',
  'themes/light.css',
  'themes/accents.css',
]);

for (const file of files) {
  const relToStyles = relative(STYLES_DIR, file).replace(/\\/g, '/');
  const raw = readFileSync(file, 'utf8');
  const clean = stripComments(raw);
  const lines = clean.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const varRe = /var\(\s*(--[a-z0-9-]+)\s*(?:,[^)]+)?\)/g;
    let match;
    while ((match = varRe.exec(line)) !== null) {
      const name = match[1];
      if (!definedVars.has(name)) {
        report(file, i + 1, `undefined CSS variable ${name}`);
      }
      if (!exempt.has(relToStyles)) {
        if (FORBIDDEN_PALETTE_PREFIXES.some((prefix) => name.startsWith(prefix))) {
          report(file, i + 1, `forbidden palette reference ${name}`);
        }
      }
    }
  }
}

// 2. Ensure dark.css and light.css define the exact same semantic tokens in the same order.
const darkCss = readFileSync(resolve(STYLES_DIR, 'themes/dark.css'), 'utf8');
const lightCss = readFileSync(resolve(STYLES_DIR, 'themes/light.css'), 'utf8');
const darkTokens = extractDefs(darkCss);
const lightTokens = extractDefs(lightCss);

if (darkTokens.length !== lightTokens.length || darkTokens.some((t, idx) => t !== lightTokens[idx])) {
  console.error('themes/dark.css and themes/light.css must define the exact same semantic tokens in the same order.');
  const darkSet = new Set(darkTokens);
  const lightSet = new Set(lightTokens);
  for (const t of darkTokens) {
    if (!lightSet.has(t)) console.error(`  missing in light.css: ${t}`);
  }
  for (const t of lightTokens) {
    if (!darkSet.has(t)) console.error(`  missing in dark.css: ${t}`);
  }
  hasError = true;
}

if (hasError) {
  process.exitCode = 1;
} else {
  console.log(`check-theme-tokens: ok (${files.length} CSS files, ${definedVars.size} variables)`);
}
