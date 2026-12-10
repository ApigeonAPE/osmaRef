import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packagedExecutable = process.argv[2];
const electronBinary = packagedExecutable ? resolve(packagedExecutable) : require('electron');
const userData = await mkdtemp(join(tmpdir(), 'osmaref-smoke-'));

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const args = [
  ...(packagedExecutable ? [] : [resolve(repoRoot, 'apps/desktop')]),
  '--smoke-test',
  `--user-data-dir=${userData}`,
  // Keep supporting restricted CI environments outside macOS.
  ...(process.platform === 'darwin' ? [] : ['--disable-gpu', '--no-sandbox']),
];

try {
  const child = spawn(electronBinary, args, { stdio: 'inherit', env });
  const [code, signal] = await once(child, 'close');
  if (signal) console.error(`[osmaRef] Electron exited with signal ${signal}`);
  process.exitCode = code ?? 1;
} catch (error) {
  console.error('[osmaRef] failed to start Electron:', error.message);
  process.exitCode = 1;
} finally {
  await rm(userData, { recursive: true, force: true });
}
