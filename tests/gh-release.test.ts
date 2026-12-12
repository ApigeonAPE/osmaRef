import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const config = readFileSync('apps/desktop/electron-builder.yml', 'utf8');
const owner = config.match(/^\s*owner:\s*(\S+)/m)![1]!;
const repo = config.match(/^\s*repo:\s*(\S+)/m)![1]!;
const script = '../apps/desktop/scripts/gh-release.mjs';

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn());
  for (const key of ['GITHUB_RELEASE_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([`other-${owner}/${repo}`, `${owner}/other-${repo}`])(
  'rejects a mismatched workflow repository %s before checking credentials or contacting GitHub',
  async repository => {
    vi.stubEnv('GITHUB_REPOSITORY', repository);
    await expect(import(script)).rejects.toThrow(
      `Refusing to release ${owner}/${repo} from ${repository}`,
    );
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([undefined, `${owner}/${repo}`.toUpperCase()])(
  'preserves the token check for local or matching repository %s',
  async repository => {
    vi.stubEnv('GITHUB_REPOSITORY', repository);
    await expect(import(script)).rejects.toThrow('no GitHub token');
    expect(fetch).not.toHaveBeenCalled();
  },
);
