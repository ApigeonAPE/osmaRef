import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createEmptyTournament, type MatchFlow } from '@osmaref/contracts';
import { createSession } from '@osmaref/domain';
import { createAppStore } from '../apps/desktop/src/main/store';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-store-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('store data upgrade', () => {
  it('reports an unreadable database without replacing it or creating a JSON store', async () => {
    const dir = tempDir();
    const path = join(dir, 'osmaRef.db');
    writeFileSync(path, 'unreadable SQLite fixture');
    await expect(createAppStore(dir)).rejects.toThrow(path);
    expect(readFileSync(path, 'utf8')).toBe('unreadable SQLite fixture');
    expect(existsSync(join(dir, 'osmaRef-store.json'))).toBe(false);
  });

  it('rolls back an upgrade if a migration fails', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    first.saveTournament(createEmptyTournament('Preserved'));
    first.close();

    const path = join(dir, 'osmaRef.db');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 2; DROP TABLE migrations; CREATE TABLE migrations (invalid TEXT);');
    db.close();

    await expect(createAppStore(dir)).rejects.toThrow(path);
    expect(existsSync(join(dir, 'osmaRef-store.json'))).toBe(false);
    const check = new DatabaseSync(path);
    try {
      expect(check.prepare('PRAGMA user_version').get()?.['user_version']).toBe(2);
      expect(check.prepare('SELECT name FROM tournaments').get()?.['name']).toBe('Preserved');
    } finally {
      check.close();
    }
  });

  it('clears old tournaments and sessions but keeps runtime logs', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    const tournament = createEmptyTournament('Before upgrade');
    first.saveTournament(tournament);
    first.appendRuntimeLog({
      id: 'log_1',
      at: '2026-01-01T00:00:00.000Z',
      level: 'info',
      scope: 'app',
      message: 'kept across the upgrade',
      details: null,
    });
    first.close();

    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    db.exec('PRAGMA user_version = 2;');
    db.close();

    const second = await createAppStore(dir);
    expect(second.listTournaments()).toEqual([]);
    expect(second.listSessions()).toEqual([]);
    expect(second.listRuntimeLogs().map((entry) => entry.message)).toContain(
      'kept across the upgrade',
    );
    expect(
      second.listRuntimeLogs().some((entry) => entry.message.includes('discarded')),
    ).toBe(true);
    second.close();

    const check = new DatabaseSync(join(dir, 'osmaRef.db'));
    expect(Number(check.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(6);
    check.close();
  });

  it('does not clear current data on a normal reopen', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    first.saveTournament(createEmptyTournament('Survives'));
    first.close();

    const second = await createAppStore(dir);
    expect(second.listTournaments().map((entry) => entry.name)).toEqual(['Survives']);
    second.close();
  });

  it('deletes sessions together with their tournament', async () => {
    const dir = tempDir();
    const store = await createAppStore(dir);
    const tournament = store.saveTournament(createEmptyTournament('Deletion'));
    const flow: MatchFlow = {
      id: 'flow',
      name: 'flow',
      phases: [
        {
          id: 'pick',
          action: 'pick',
          countPerTeam: 1,
          phaseOrder: 'abab',
        },
      ],
      triggers: [],
    };
    store.saveSession(
      createSession(
        {
          id: 'sess_delete',
          tournamentId: tournament.id,
          matchId: 'match_delete',
          matchName: 'Deletion / match',
          teamOneId: '0',
          teamTwoId: '1',
          tournamentRevision: tournament.revision,
          rulesetId: 0,
          matchType: 'team_versus',
          transport: 'referee_hub',
          bestOf: 1,
          now: '2026-01-01T00:00:00.000Z',
        },
        flow,
      ),
    );
    expect(store.getSession('sess_delete')).not.toBeNull();
    store.deleteTournament(tournament.id);
    expect(store.getSession('sess_delete')).toBeNull();
    store.close();
  });
});
