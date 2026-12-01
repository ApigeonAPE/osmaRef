import { describe, expect, it } from 'vitest';
import { createEmptyTournament, type Tournament } from '@osmaref/contracts';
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
    source: {
      provider: 'mayumi',
      remoteId: 'mayumi:CUP',
      remoteRevision: null,
      etag: null,
      importedAt: '2026-01-01T00:00:00.000Z',
    },
    stages: [
      {
        ...stage,
        name: 'Qualifier',
        matches: [
          {
            type: 'match',
            id: 'm1',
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
            source: {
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

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'm1' });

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

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'm1' });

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
      matchId: 'm1',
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

    const result = await syncWith(fetchImpl).pushSession({ tournamentId: 't1', matchId: 'm1' });

    expect(result.status).toBe('synced');
    expect(gets).toBe(2);
    const posts = calls.filter((call) => call.init?.method === 'POST');
    expect(JSON.parse(String(posts[0]!.init!.body)).version).toBe('v1');
    expect(JSON.parse(String(posts[1]!.init!.body)).version).toBe('v2');
  });
});
