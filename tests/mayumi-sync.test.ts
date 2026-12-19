import { describe, expect, it } from 'vitest';
import { createEmptyTournament, type MayumiSnapshot, type Tournament } from '@osmaref/contracts';
import {
  MayumiSync,
  canonicalMatchUrl,
  mergeMatchUrls,
} from '../apps/desktop/src/main/mayumi-sync';

function tournament(): Tournament {
  const base = createEmptyTournament('Mayumi Cup');
  const stage = base.stages[0]!;
  return {
    ...base,
    abbreviation: 'CUP',
    sync: {
      status: 'tracing',
      remote: { provider: 'mayumi', id: 'CUP' },
    },
    stages: [
      {
        ...stage,
        name: 'Qualifier',
        matches: [
          {
            type: 'match',
            id: 'a1b2c3d4',
            groupId: null,
            refereeIds: [],
            scheduledAt: '2026-01-01T12:00:00.000Z',
            result: {
              scoreRed: 1,
              scoreBlue: 0,
              roomIds: [123, 124],
              activeRoomId: 124,
              beatmaps: [],
            },
            teamRedId: 0,
            teamBlueId: 1,
            roomMode: 'team_versus',
            external: {
              provider: 'mayumi',
              stageName: 'Qualifier',
              matchId: 'uuid-1',
              lobbyName: null,
              matchUrls: ['https://osu.ppy.sh/community/matches/100'],
            },
          },
        ],
      },
    ],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function syncWith(fetchImpl: typeof fetch, cookie: string | null = 'uuid') {
  return new MayumiSync({
    session: { cookie: async () => cookie },
    store: { getTournament: () => tournament() },
    fetch: fetchImpl,
  });
}

describe('Mayumi match sync', () => {
  it('normalises match links', () => {
    expect(canonicalMatchUrl('https://osu.ppy.sh/community/matches/123')).toBe(
      'https://osu.ppy.sh/community/matches/123',
    );
    expect(canonicalMatchUrl('https://osu.ppy.sh/mp/123')).toBe(
      'https://osu.ppy.sh/community/matches/123',
    );
    expect(canonicalMatchUrl('not a link')).toBeNull();
  });

  it('merges existing links with local rooms without duplicates', () => {
    expect(
      mergeMatchUrls(
        ['https://osu.ppy.sh/community/matches/100', 'https://osu.ppy.sh/mp/100'],
        ['https://osu.ppy.sh/community/matches/123'],
      ),
    ).toEqual([
      'https://osu.ppy.sh/community/matches/100',
      'https://osu.ppy.sh/community/matches/123',
    ]);
  });

  it('posts the merged MP links with the current version', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init });
      if (init?.method === 'POST') {
        return jsonResponse({ ok: true, match_urls: JSON.parse(String(init.body)).match_urls });
      }
      return jsonResponse({
        version: 'v1',
        match_urls: ['https://osu.ppy.sh/community/matches/100'],
      });
    }) as typeof fetch;

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'a1b2c3d4' });

    expect(result.status).toBe('synced');
    const post = calls.find((call) => call.init?.method === 'POST');
    expect(post?.url).toContain('/api/schedule-match-result?');
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      version: 'v1',
      match_urls: [
        'https://osu.ppy.sh/community/matches/100',
        'https://osu.ppy.sh/community/matches/123',
        'https://osu.ppy.sh/community/matches/124',
      ],
    });
  });

  it('does not post when every local link already exists', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init });
      return jsonResponse({
        version: 'v1',
        match_urls: [
          'https://osu.ppy.sh/community/matches/100',
          'https://osu.ppy.sh/community/matches/123',
          'https://osu.ppy.sh/community/matches/124',
        ],
      });
    }) as typeof fetch;

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'a1b2c3d4' });

    expect(result.status).toBe('unchanged');
    expect(calls.some((call) => call.init?.method === 'POST')).toBe(false);
  });

  it('skips when the user is not signed in', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse({});
    }) as typeof fetch;

    const result = await syncWith(fetchImpl, null).pushSession({
      tournamentId: 't1',
      matchId: 'a1b2c3d4',
    });

    expect(result.status).toBe('not-signed-in');
    expect(called).toBe(false);
  });

  it('retries once after a version conflict', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let gets = 0;
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init });
      if (init?.method === 'POST') {
        return calls.filter((call) => call.init?.method === 'POST').length === 1
          ? jsonResponse({}, 409)
          : jsonResponse({ ok: true });
      }
      gets += 1;
      return jsonResponse({
        version: gets === 1 ? 'v1' : 'v2',
        match_urls: [],
      });
    }) as typeof fetch;

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'a1b2c3d4' });

    expect(result.status).toBe('synced');
    expect(gets).toBe(2);
    const posts = calls.filter((call) => call.init?.method === 'POST');
    expect(JSON.parse(String(posts[0]!.init!.body)).version).toBe('v1');
    expect(JSON.parse(String(posts[1]!.init!.body)).version).toBe('v2');
  });
});

function tracedSnapshot(): MayumiSnapshot {
  return {
    info: { name: 'CUP', abbreviation: 'CUP', mode: 'osu' },
    players: {
      groups: [
        { name: 'Alpha', members: [11], captains: [10] },
        { name: 'Beta', members: [21], captains: [20] },
      ],
      players: [
        { uid: 10, name: 'Alpha Captain', player: true },
        { uid: 11, name: 'Alpha Member', player: true },
        { uid: 20, name: 'Beta Captain', player: true },
        { uid: 21, name: 'Beta Member', player: true },
      ],
    },
    schedule: [
      {
        stage_name: 'Qualifier',
        match_info: [
          {
            match_id: 'uuid-1',
            datetime: '2026-01-01T12:00:00Z',
            team1: { uid: [10], name: 'Alpha' },
            team2: { uid: [20], name: 'Beta' },
            team1_score: 2,
            team2_score: 1,
          },
        ],
      },
    ],
    mapPools: null,
    roundInfo: null,
    draw: null,
  };
}

describe('Mayumi tracing on startup', () => {
  function harness(initial: Tournament, overrides: { fail?: boolean } = {}) {
    let current = initial;
    const saved: Tournament[] = [];
    let changed = 0;
    let fetches = 0;
    const changedNames: string[] = [];
    const failedNames: string[] = [];
    const logs: { level: string; scope: string; message: string }[] = [];
    const sync = new MayumiSync({
      session: { cookie: async () => null },
      store: { getTournament: () => current },
      tracingStore: {
        listTournaments: () => [current],
        getTournament: () => current,
        saveTournament: (next) => {
          current = { ...next, revision: next.revision + 1 };
          saved.push(current);
          return current;
        },
      },
      mayumi: {
        fetchSnapshot: async () => {
          fetches += 1;
          if (overrides.fail) throw new Error('offline');
          return tracedSnapshot();
        },
      },
      logger: {
        runtime: (level: string, scope: string, message: string) => {
          logs.push({ level, scope, message });
        },
      },
      onChanged: (saved) => {
        changed += 1;
        changedNames.push(saved.name);
      },
      onFailed: (failed) => {
        failedNames.push(failed.name);
      },
    });
    return {
      sync,
      saved,
      logs,
      changedNames,
      failedNames,
      stats: () => ({ changed, fetches }),
    };
  }

  it('writes only when Mayumi actually changed something', async () => {
    const harnessed = harness(tournament());
    await harnessed.sync.traceOnStartup();
    expect(harnessed.saved).toHaveLength(1);
    expect(harnessed.stats()).toEqual({ changed: 1, fetches: 1 });
    expect(harnessed.changedNames).toEqual(['CUP']);
    expect(harnessed.saved[0]!.teams.map((team) => team.name)).toEqual(['Alpha', 'Beta']);

    // A second run sees the already merged document and writes nothing.
    await harnessed.sync.traceOnStartup();
    expect(harnessed.saved).toHaveLength(1);
    expect(harnessed.stats()).toEqual({ changed: 1, fetches: 2 });
  });

  it('skips tournaments whose tracing is off', async () => {
    const base = tournament();
    const untracked: Tournament = {
      ...base,
      sync: { ...base.sync, status: 'local' },
    };
    const harnessed = harness(untracked);
    await harnessed.sync.traceOnStartup();
    expect(harnessed.stats()).toEqual({ changed: 0, fetches: 0 });
    expect(harnessed.saved).toHaveLength(0);
  });

  it('disables tracing and notifies when an update fails', async () => {
    const harnessed = harness(tournament(), { fail: true });
    await harnessed.sync.traceOnStartup();
    expect(harnessed.stats()).toEqual({ changed: 0, fetches: 1 });
    expect(harnessed.saved).toHaveLength(1);
    expect(harnessed.saved[0]!.sync.status).toBe('local');
    expect(harnessed.saved[0]!.sync.remote).toEqual({ provider: 'mayumi', id: 'CUP' });
    expect(harnessed.failedNames).toEqual(['Mayumi Cup']);
    expect(harnessed.logs.map((entry) => entry.level)).toEqual(['warn', 'info']);
    expect(harnessed.logs[0]!.scope).toBe('mayumi');
    expect(harnessed.logs[0]!.message).toContain('offline');

    // Tracing is off now, so the next start does not retry.
    await harnessed.sync.traceOnStartup();
    expect(harnessed.stats()).toEqual({ changed: 0, fetches: 1 });
    expect(harnessed.saved).toHaveLength(1);
    expect(harnessed.failedNames).toEqual(['Mayumi Cup']);
  });
});
