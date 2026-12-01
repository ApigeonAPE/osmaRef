import { findMatch, type MatchSession, type Tournament } from '@osmaref/contracts';
import type { AppStore } from './store';

const BASE_URL = 'https://mayumi.xyz';
const REQUEST_TIMEOUT = 20_000;

export type MayumiSyncStatus =
  | 'synced'
  | 'unchanged'
  | 'skipped'
  | 'not-signed-in'
  | 'forbidden'
  | 'conflict'
  | 'network'
  | 'error';

export interface MayumiSyncResult {
  status: MayumiSyncStatus;
  message?: string;
}

export interface MayumiSyncDeps {
  session: { cookie(): Promise<string | null> };
  store: Pick<AppStore, 'getTournament'>;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
}

/** Normalises `/community/matches/123` and `/mp/123` to one canonical URL. */
export function canonicalMatchUrl(value: string): string | null {
  const match = /(?:community\/matches|mp)\/(\d+)/.exec(value);
  return match ? `https://osu.ppy.sh/community/matches/${match[1]}` : null;
}

/** Merges existing Mayumi links with local room links, keeping order and uniqueness. */
export function mergeMatchUrls(
  existing: readonly string[],
  local: readonly string[],
): string[] {
  const merged: string[] = [];
  for (const value of [...existing, ...local]) {
    const canonical = canonicalMatchUrl(value);
    if (canonical && !merged.includes(canonical)) merged.push(canonical);
  }
  return merged;
}

/** `mayumi:ABBR` is the import remote id; fall back to the tournament abbreviation. */
export function mayumiAbbreviation(tournament: Tournament): string | null {
  const remoteId = tournament.source?.remoteId ?? '';
  if (remoteId.startsWith('mayumi:')) return remoteId.slice('mayumi:'.length) || null;
  return tournament.abbreviation || null;
}

/**
 * Writes a finished match's MP links back to Mayumi.
 *
 * Only `match_urls` is sent: Mayumi downloads the scores itself. The call is
 * intentionally fire-and-forget from the IPC handler so saving the local
 * tournament never waits for Mayumi.
 */
export class MayumiSync {
  private readonly requestTimeoutMs: number;

  constructor(private readonly deps: MayumiSyncDeps) {
    this.requestTimeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT;
  }

  async pushSession(
    session: Pick<MatchSession, 'tournamentId' | 'matchId'>,
  ): Promise<MayumiSyncResult> {
    const cookie = await this.deps.session.cookie();
    if (!cookie) return { status: 'not-signed-in' };

    const tournament = this.deps.store.getTournament(session.tournamentId);
    if (!tournament || tournament.source?.provider !== 'mayumi') {
      return { status: 'skipped' };
    }
    const match = findMatch(tournament, session.matchId);
    if (!match?.source || match.source.provider !== 'mayumi') {
      return { status: 'skipped' };
    }
    const abbreviation = mayumiAbbreviation(tournament);
    if (!abbreviation) return { status: 'skipped' };

    const local = [
      ...match.source.matchUrls,
      ...match.result.roomIds.map((id) => `https://osu.ppy.sh/community/matches/${id}`),
    ];
    if (local.length === 0) return { status: 'skipped' };

    const query = new URLSearchParams({
      tournament_name: abbreviation,
      stage_name: match.source.stageName,
      match_id: match.source.matchId,
    });

    try {
      return await this.push(cookie, query, local);
    } catch {
      return { status: 'network', message: 'Cannot reach Mayumi.' };
    }
  }

  private async push(
    cookie: string,
    query: URLSearchParams,
    local: readonly string[],
    retry = true,
  ): Promise<MayumiSyncResult> {
    const current = await this.request(`/api/schedule-match-result?${query}`, cookie);
    if (current.status === 401) return { status: 'not-signed-in' };
    if (current.status === 403) {
      return { status: 'forbidden', message: 'This Mayumi account cannot edit the match result.' };
    }
    if (!current.ok) {
      return { status: 'error', message: `Mayumi answered ${current.status}.` };
    }

    const record = (await current.json().catch(() => null)) as {
      version?: string;
      match_urls?: string[];
    } | null;
    if (!record?.version) {
      return { status: 'error', message: 'Mayumi returned an invalid match result.' };
    }

    const existing = mergeMatchUrls(record.match_urls ?? [], []);
    const merged = mergeMatchUrls(existing, local);
    if (merged.length === existing.length) return { status: 'unchanged' };

    const response = await this.request(`/api/schedule-match-result?${query}`, cookie, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: record.version, match_urls: merged }),
    });
    if (response.status === 409 && retry) {
      return this.push(cookie, query, local, false);
    }
    if (response.status === 401) return { status: 'not-signed-in' };
    if (response.status === 403) {
      return { status: 'forbidden', message: 'This Mayumi account cannot edit the match result.' };
    }
    if (response.status === 409) {
      return { status: 'conflict', message: 'The Mayumi match result changed; retry later.' };
    }
    if (!response.ok) {
      return { status: 'error', message: `Mayumi answered ${response.status}.` };
    }
    return { status: 'synced' };
  }

  private async request(
    path: string,
    cookie: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const send = this.deps.fetch ?? fetch;
    return send(`${BASE_URL}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        Cookie: `uuid=${cookie}`,
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
  }
}
