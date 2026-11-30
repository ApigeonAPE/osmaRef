import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronViteBin = resolve(
  dirname(require.resolve('electron-vite/package.json')),
  'bin/electron-vite.js',
);

/**
 * Runs the normal dev server with the updater pretending to be an installed
 * build (`OSMAREF_DEV_INSTALL=1`). See UpdateManager for what that changes.
 */
const child = spawn(process.execPath, [electronViteBin, 'dev'], {
  cwd: desktopRoot,
  stdio: 'inherit',
  env: { ...process.env, OSMAREF_DEV_INSTALL: '1' },
});

child.on('error', (error) => {
  console.error('[osmaRef] failed to start dev:install', error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
