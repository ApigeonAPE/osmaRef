import { describe, expect, it, vi } from 'vitest';
import {
  DISCORD_EMBED_COLOR,
  DISCORD_MAX_EMBEDS,
  buildAutomationEmbeds,
  buildDiscordWebhookPayload,
  payloadFromEmbeds,
  sendDiscordWebhook,
} from '@osmaref/adapters';
import { MatchSessionSchema, createEmptyTournament } from '@osmaref/contracts';

const URL = 'https://discord.com/api/webhooks/1/token';

describe('discord webhook payload', () => {
  it('turns messages into embeds and drops empty ones', () => {
    expect(buildDiscordWebhookPayload(['one', '  ', '', 'two'])).toEqual({
      embeds: [
        { description: 'one', color: DISCORD_EMBED_COLOR },
        { description: 'two', color: DISCORD_EMBED_COLOR },
      ],
    });
  });

  it('caps embeds at the discord limit', () => {
    const messages = Array.from({ length: DISCORD_MAX_EMBEDS + 5 }, (_, i) => `m${i}`);
    expect(buildDiscordWebhookPayload(messages).embeds).toHaveLength(DISCORD_MAX_EMBEDS);
  });
});

describe('discord webhook style', () => {
  it('applies the shared presentation settings', () => {
    const payload = buildDiscordWebhookPayload(['hi'], {
      authorName: 'osu! referee',
      authorImage: 'https://example.com/a.png',
      bottomImage: 'https://example.com/b.png',
      footerIconUrl: 'https://example.com/i.png',
      footerText: 'Cup 2026',
    });

    expect(payload).toEqual({
      username: 'osu! referee',
      avatar_url: 'https://example.com/a.png',
      embeds: [
        {
          description: 'hi',
          color: DISCORD_EMBED_COLOR,
          image: { url: 'https://example.com/b.png' },
          footer: { text: 'Cup 2026', icon_url: 'https://example.com/i.png' },
        },
      ],
    });
  });

  it('keeps an embed footer when only the icon is configured', () => {
    const payload = payloadFromEmbeds([{ description: 'hi', footer: { text: 'Cup' } }], {
      footerIconUrl: 'https://example.com/i.png',
    });

    expect(payload.embeds[0]?.footer).toEqual({
      text: 'Cup',
      icon_url: 'https://example.com/i.png',
    });
  });

  it('omits blank settings', () => {
    expect(
      payloadFromEmbeds([{ description: 'hi' }], { authorName: ' ', footerText: '' }),
    ).toEqual({ embeds: [{ description: 'hi' }] });
  });
});

describe('sendDiscordWebhook', () => {
  it('posts json and reports success', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const result = await sendDiscordWebhook(URL, buildDiscordWebhookPayload(['hi']), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: true, status: 204 });
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe(URL);
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(String(call[1].body))).toEqual({
      embeds: [{ description: 'hi', color: DISCORD_EMBED_COLOR }],
    });
  });

  it('reports non-2xx responses', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
    const result = await sendDiscordWebhook(URL, buildDiscordWebhookPayload(['hi']), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: false, status: 404 });
  });

  it('reports network errors', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('boom');
    });
    const result = await sendDiscordWebhook(URL, buildDiscordWebhookPayload(['hi']), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('boom');
  });

  it('does nothing without messages', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const result = await sendDiscordWebhook(URL, buildDiscordWebhookPayload([' ']), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: true, status: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('buildAutomationEmbeds v10 guards', () => {
  it('resolves ban links by beatmapId, strips osmaref-cover thumbnails, clamps long titles, and hides lobby score fields', () => {
    const tournament = createEmptyTournament('LongTournament');
    const stage = tournament.stages[0]!;
    stage.slots = [
      {
        category: 'NM',
        beatmapId: 1002,
        rulesetId: null,
        requiredMods: [],
        freemod: false,
        beatmap: { title: 'Shifted Two', artist: 'Artist B', mapper: 'M', difficultyName: 'Insane', beatmapsetId: 2, coverUrl: 'osmaref-cover://cover/abc/1002.jpg' },
      },
      {
        category: 'NM',
        beatmapId: 1001,
        rulesetId: null,
        requiredMods: [],
        freemod: false,
        beatmap: { title: 'Original One', artist: 'Artist A', mapper: 'M', difficultyName: 'Hard', beatmapsetId: 1, coverUrl: 'https://assets.ppy.sh/beatmaps/1/covers/cover.jpg' },
      },
    ];
    stage.matches = [
      {
        type: 'match',
        id: 'k7m2p9x4',
        groupId: null,
        teamRedId: 0,
        teamBlueId: 1,
        refereeIds: [],
        scheduledAt: '2026-01-01T00:00:00.000Z',
        roomMode: 'team_versus',
        result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
      },
    ];
    const longName = 'A'.repeat(300);
    const session = MatchSessionSchema.parse({
      id: 's1',
      tournamentId: tournament.id,
      matchId: 'k7m2p9x4',
      tournamentRevision: 1,
      matchName: longName,
      teamOneId: '0',
      teamTwoId: '1',
      transport: 'irc',
      status: 'finished',
      bestOf: 9,
      actions: [
        { id: 'act1', kind: 'ban', teamId: '0', slotLabel: 'NM1', beatmapId: 1001, byUserId: 1, at: '2026-01-01T00:01:00.000Z' },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const ctx = {
      tournament: tournament.name,
      stage: stage.name,
      match: longName,
      team_red: 'Team 1',
      team_blue: 'Team 2',
      score_red: 0,
      score_blue: 0,
      beatmap: 'Map',
      beatmap_id: '1002',
      action_team: 'Team 1',
      action: 'ban',
      action_next: '',
      next_team: '',
      mapscore_red: 0,
      mapscore_blue: 0,
      mapscore_diff: 0,
      slot: '',
      winner: '',
    };

    const finished = buildAutomationEmbeds({ trigger: 'match_finished', tournament, session, context: ctx, beatmap: null });
    expect(finished[0]?.description).toContain('Original One');
    expect(finished[0]?.description).toContain('/b/1001');

    const started = buildAutomationEmbeds({
      trigger: 'beatmap_started',
      tournament,
      session,
      context: ctx,
      beatmap: { id: 1002, title: 'T', artist: 'A', mapper: 'M', difficultyName: 'D', mode: 'osu', beatmapsetId: 2, beatmapUrl: '', coverUrl: 'osmaref-cover://cover/abc/1002.jpg' },
    });
    expect(started[0]?.thumbnail).toBeUndefined();
    expect(started[0]?.title?.length).toBeLessThanOrEqual(256);

    const action = buildAutomationEmbeds({ trigger: 'action_applied', tournament, session, context: ctx, beatmap: null });
    expect(action[0]?.title?.length).toBeLessThanOrEqual(256);

    const lobbySession = { ...session, matchKind: 'lobby' as const };
    const createdLobby = buildAutomationEmbeds({ trigger: 'match_created', tournament, session: lobbySession, context: ctx, beatmap: null });
    expect(createdLobby[0]?.fields?.some((f) => f.name === 'Best of')).toBe(false);
    const startedLobby = buildAutomationEmbeds({ trigger: 'beatmap_started', tournament, session: lobbySession, context: ctx, beatmap: null });
    expect(startedLobby[0]?.fields?.some((f) => f.name === 'Score')).toBe(false);
  });
});
