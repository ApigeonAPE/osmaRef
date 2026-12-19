import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  MATCH_ID_PATTERN,
  createEmptyTournament,
  type MatchFlow,
} from '@osmaref/contracts';
import { createSession } from '@osmaref/domain';
import {
  JsonStore,
  StoreMigrationDeclinedError,
  createAppStore,
  formatMigrationDialog,
  type PendingStoreMigration,
} from '../apps/desktop/src/main/store';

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
    expect(Number(check.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(7);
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

  it('leaves the database untouched when a destructive upgrade is declined', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    first.saveTournament(createEmptyTournament('Keep me'));
    first.close();

    const path = join(dir, 'osmaRef.db');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 2;');
    db.close();

    let seenPending: PendingStoreMigration | null = null;
    await expect(
      createAppStore(dir, {
        confirmMigration: async (pending) => {
          seenPending = pending;
          return false;
        },
      }),
    ).rejects.toBeInstanceOf(StoreMigrationDeclinedError);
    expect(seenPending).not.toBeNull();
    expect(seenPending!.items.map((item) => item.id)).toEqual(['store-schema-upgrade']);
    expect(seenPending!.items[0]!.destructive).toBe(true);

    const check = new DatabaseSync(path);
    try {
      expect(Number(check.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(2);
      expect(check.prepare('SELECT name FROM tournaments').get()?.['name']).toBe('Keep me');
    } finally {
      check.close();
    }

    const upgraded = await createAppStore(dir, { confirmMigration: () => true });
    expect(upgraded.listTournaments()).toEqual([]);
    upgraded.close();

    const after = new DatabaseSync(path);
    try {
      expect(Number(after.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(7);
    } finally {
      after.close();
    }
  });

  it('formats migration confirmation dialog options for zh-CN and en', () => {
    const pending: PendingStoreMigration = {
      dbPath: 'C:/data/osmaRef.db',
      items: [
        {
          id: 'store-schema-upgrade',
          destructive: true,
          summary: {
            en: 'Upgrade schema from v2 to v7.',
            zh: '将数据库结构从 v2 升级到 v7。',
          },
          impact: {
            en: 'Old tournaments are discarded.',
            zh: '旧版赛事将被清空。',
          },
        },
      ],
    };

    const zh = formatMigrationDialog(pending, 'zh-CN');
    expect(zh.type).toBe('warning');
    expect(zh.buttons).toEqual(['确定', '退出']);
    expect(zh.defaultId).toBe(0);
    expect(zh.cancelId).toBe(1);
    expect(zh.detail).toContain('将数据库结构从 v2 升级到 v7。');
    expect(zh.detail).toContain('旧版赛事将被清空。');
    expect(zh.detail).toContain('C:/data/osmaRef.db');

    const en = formatMigrationDialog(pending, 'en');
    expect(en.type).toBe('warning');
    expect(en.buttons).toEqual(['Confirm', 'Quit']);
    expect(en.defaultId).toBe(0);
    expect(en.cancelId).toBe(1);
    expect(en.detail).toContain('Upgrade schema from v2 to v7.');
    expect(en.detail).toContain('Old tournaments are discarded.');
    expect(en.detail).toContain('C:/data/osmaRef.db');

    const info = formatMigrationDialog(
      {
        dbPath: 'C:/data/osmaRef.db',
        items: [{ ...pending.items[0]!, destructive: false }],
      },
      'en',
    );
    expect(info.type).toBe('info');
  });

  it('deletes sessions together with their tournament', async () => {
    const dir = tempDir();
    const store = await createAppStore(dir);
    const tournament = store.saveTournament(createEmptyTournament('Deletion'));
    const flow: MatchFlow = {
      phases: [
        {
          action: 'pick',
          countPerTeam: 1,
          order: 'abab',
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

  it('preserves tournaments, sessions, covers, custom winByRuleId and logs when upgrading SQLite v6 to v7', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'osmaRef.db');
    seedV6Database(dbPath, { includeOptionalColumns: true });

    let seenPending: PendingStoreMigration | null = null;
    await expect(
      createAppStore(dir, {
        confirmMigration: (pending) => {
          seenPending = pending;
          return false;
        },
      }),
    ).rejects.toBeInstanceOf(StoreMigrationDeclinedError);
    expect(seenPending!.items.map((item) => item.id)).toEqual(['store-schema-upgrade-v6-to-v7']);
    expect(seenPending!.items[0]!.destructive).toBe(false);

    // Database must stay at v6 when declined.
    const declinedCheck = new DatabaseSync(dbPath);
    expect(Number(declinedCheck.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(6);
    declinedCheck.close();

    const store = await createAppStore(dir, { confirmMigration: () => true });
    try {
      const tournaments = store.listTournaments();
      expect(tournaments).toHaveLength(1);
      const t = tournaments[0]!;
      expect(t.version).toBe(10);
      expect(t.id).toBe('t1a2b3');
      expect(t.sync).toEqual({ status: 'tracing', remote: { provider: 'mayumi', id: 'V6C' } });
      expect(t.teams).toHaveLength(2);
      expect(t.stages).toHaveLength(2);
      expect(t.stages[0]!.type).toBe('group');
      expect(t.stages[0]!.flow).toBeNull();
      const finals = t.stages[1]!;
      expect(finals.type).toBe('knockout');
      expect('groups' in finals).toBe(false);
      expect(finals.winByRuleId).toBe('winby_custom_v6');
      expect(finals.slots[0]!.beatmap?.coverUrl).toBe('osmaref-cover://cover/t1a2b3/501.jpg');
      expect(finals.slots[0]!.freemod).toBe(true);
      expect('allowedMods' in finals.slots[0]!).toBe(false);
      const migratedMatch = finals.matches[0]!;
      expect(migratedMatch.id).toMatch(MATCH_ID_PATTERN);
      expect(migratedMatch.external?.stageName).toBe('Grand Finals');
      expect(migratedMatch.type).toBe('match');
      if (migratedMatch.type !== 'match') throw new Error('expected match fixture');
      expect(migratedMatch.result.scoreRed).toBe(2);
      expect(migratedMatch.result.roomIds).toEqual([901]);
      expect(migratedMatch.result.beatmaps[0]?.winner).toBe('red');
      expect(migratedMatch.result.beatmaps[0]?.scores[0]?.userId).toBeNull();

      const sessions = store.listSessions();
      expect(sessions).toHaveLength(1);
      const session = sessions[0]!;
      expect(session.matchId).toBe(migratedMatch.id);
      expect(session.configSnapshot?.version).toBe(10);
      expect(session.queue.map((item) => item.stepId)).toEqual(['phase:0', 'trigger:0']);
      expect(session.flowTriggers[0]?.subject).toBe('blue');
      expect(session.triggerCounts).toEqual({ '0': 1 });

      const logs = store.listRuntimeLogs();
      expect(logs.some((entry) => entry.message.includes('existing v6 log'))).toBe(true);
      expect(logs.some((entry) => entry.message.includes('migrated 1 tournament(s) and 1 session(s)'))).toBe(true);
    } finally {
      store.close();
    }

    const after = new DatabaseSync(dbPath);
    try {
      expect(Number(after.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(7);
      const tables = new Set(
        after
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((row) => String(row['name'])),
      );
      expect(tables.has('flows')).toBe(false);
    } finally {
      after.close();
    }
  });

  it('upgrades older v6 databases missing optional columns (source_tracing, matches.source, beatmap mode)', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'osmaRef.db');
    seedV6Database(dbPath, { includeOptionalColumns: false });

    const store = await createAppStore(dir);
    try {
      const tournaments = store.listTournaments();
      expect(tournaments).toHaveLength(1);
      expect(tournaments[0]!.sync).toEqual({ status: 'local', remote: { provider: 'mayumi', id: 'V6C' } });
      expect(tournaments[0]!.stages[1]!.slots[0]!.beatmap?.title).toBe('Song');
      expect(tournaments[0]!.stages[1]!.slots[0]!.beatmap?.mode).toBeUndefined();
      expect(tournaments[0]!.stages[1]!.matches[0]!.external).toBeUndefined();
      expect(store.listSessions()).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('preserves v6 tournaments and sessions in JsonStore upgrade', () => {
    const dir = tempDir();
    const file = join(dir, 'osmaRef-store.json');
    writeFileSync(
      file,
      JSON.stringify({
        dataVersion: 6,
        tournaments: [
          {
            schemaVersion: 7,
            id: 'j1a2b3',
            name: 'JSON v6 Cup',
            abbreviation: 'J6',
            platform: 'lazer',
            mode: 'osu',
            teamSize: 1,
            teams: [
              { id: 0, name: 'A', captainUserId: 1, members: [{ userId: 1, username: 'A1' }], seed: 1 },
              { id: 1, name: 'B', captainUserId: 2, members: [{ userId: 2, username: 'B1' }], seed: 2 },
            ],
            stages: [
              {
                id: 's1',
                name: 'Finals',
                order: 0,
                type: 'knockout',
                groups: [],
                bestOf: 3,
                winCondition: 'score',
                winByRuleId: 'builtin:higher-score',
                slots: [],
                flow: {
                  id: 'f1',
                  name: 'Flow',
                  phases: [{ id: 'p1', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }],
                  triggers: [],
                },
                matches: [
                  {
                    id: 'old_json_m1',
                    type: 'match',
                    groupId: null,
                    teamRedId: 0,
                    teamBlueId: 1,
                    refereeIds: [],
                    scheduledAt: '2026-05-01T12:00:00.000Z',
                    roomMode: 'team_versus',
                    result: { scoreRed: 1, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
                  },
                ],
              },
            ],
            automation: {
              match_created: [],
              beatmap_started: [],
              beatmap_completed: [],
              match_finished: [],
              action_applied: [],
            },
            webhooks: [],
            revision: 1,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
            source: null,
          },
        ],
        sessions: [
          {
            id: 'json_sess_1',
            tournamentId: 'j1a2b3',
            matchId: 'old_json_m1',
            tournamentRevision: 1,
            matchName: 'A vs B',
            teamOneId: '0',
            teamTwoId: '1',
            transport: 'referee_hub',
            status: 'active',
            bestOf: 3,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        events: [],
        runtimeLogs: [],
        lobbyLogSessions: [],
      }),
      'utf8',
    );

    const store = new JsonStore(file, 100);
    const t = store.listTournaments()[0]!;
    expect(t.version).toBe(10);
    expect('winCondition' in t.stages[0]!).toBe(false);
    const s = store.listSessions()[0]!;
    expect(s.matchId).toBe(t.stages[0]!.matches[0]!.id);
    store.close();

    // Verify the v6->v7 upgrade was flushed synchronously and survives reopening.
    const rawAfter = JSON.parse(readFileSync(file, 'utf8')) as { dataVersion: number; runtimeLogs: { message: string }[] };
    expect(rawAfter.dataVersion).toBe(7);
    expect(rawAfter.runtimeLogs.some((entry) => entry.message.includes('v6 to v7'))).toBe(true);
    const reopened = new JsonStore(file, 100);
    expect(reopened.listTournaments()[0]!.stages[0]!.matches[0]!.id).toBe(s.matchId);
    reopened.close();
  });

  it('rolls back SQLite v6 to v7 upgrade when migration throws mid-transaction', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'osmaRef.db');
    seedV6Database(dbPath, { includeOptionalColumns: true });
    // Trigger failure when upgrade tries to write into runtime_logs.
    const prep = new DatabaseSync(dbPath);
    prep.exec(
      "CREATE TRIGGER fail_v6_upgrade BEFORE INSERT ON runtime_logs BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    );
    prep.close();

    await expect(createAppStore(dir)).rejects.toThrow(/disk full/);

    const check = new DatabaseSync(dbPath);
    try {
      expect(Number(check.prepare('PRAGMA user_version').get()?.['user_version'])).toBe(6);
      const count = check.prepare('SELECT COUNT(*) AS count FROM tournaments').get();
      expect(Number(count?.['count'])).toBe(1);
      const tables = new Set(
        check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((row) => String(row['name'])),
      );
      expect(tables.has('flows')).toBe(true);
    } finally {
      check.close();
    }
  });

  it('skips a single corrupt v6 tournament or session and logs a warning', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'osmaRef.db');
    seedV6Database(dbPath, { includeOptionalColumns: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`
      INSERT INTO tournaments (
        id, schema_version, name, abbreviation, platform, mode, team_size, revision, created_at, updated_at
      ) VALUES ('bad_v6', 7, '', 'BAD', 'invalid_plat', 'osu', 4, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO sessions (id, updated_at, data) VALUES ('bad_sess', '2026-01-01T00:00:00.000Z', '{not-json');
    `);
    db.close();

    const store = await createAppStore(dir);
    try {
      expect(store.listTournaments()).toHaveLength(1);
      expect(store.listSessions()).toHaveLength(1);
      const logs = store.listRuntimeLogs();
      expect(logs.some((entry) => entry.message.includes('bad_v6'))).toBe(true);
      expect(logs.some((entry) => entry.message.includes('bad_sess'))).toBe(true);
    } finally {
      store.close();
    }
  });

  it('migrates v6 lazer tournament, lobby fixture, referees, automation and webhooks cleanly', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'osmaRef.db');
    seedV6Database(dbPath, { includeOptionalColumns: true });
    const db = new DatabaseSync(dbPath);
    db.prepare(
      'INSERT INTO tournaments (id, schema_version, name, abbreviation, platform, mode, team_size, revision, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run('l1z2r3', 7, 'V6 Lazer', 'V6L', 'lazer', 'osu', 2, 1, '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z');
    db.prepare('INSERT INTO teams VALUES (?,?,?,?,?,?)').run('l1z2r3', 0, 0, 'L1', null, null);
    db.prepare('INSERT INTO stages VALUES (?,?,?,?,?,?,?,?,?)').run('l1z2r3', 'stg_l', 0, 'Quals', 0, 'knockout', 1, 'score', 'builtin:higher-score');
    db.prepare('INSERT INTO mappool_slots VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('l1z2r3', 'stg_l', 'sl_l', 0, 'FM1', 'FM', 601, null, '[]', '["HD"]', 1, 1, null);
    db.prepare('INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      'l1z2r3', 'stg_l', 'legacy_lobby_1', 0, 'lobby', null, 'head_to_head', null, null,
      '2026-05-02T12:00:00.000Z', null, 3, 2, '[801]', 801, null,
    );
    db.prepare('INSERT INTO match_teams VALUES (?,?,?,?,?)').run('l1z2r3', 'stg_l', 'legacy_lobby_1', 0, 0);
    db.prepare('INSERT INTO match_referees VALUES (?,?,?,?,?)').run('l1z2r3', 'stg_l', 'legacy_lobby_1', 0, 777);
    db.prepare('INSERT INTO match_beatmaps VALUES (?,?,?,?,?,?,?)').run('l1z2r3', 'stg_l', 'legacy_lobby_1', 0, 'FM1', 601, 'team_one');
    db.prepare('INSERT INTO automation_messages VALUES (?,?,?,?,?)').run('l1z2r3', 'beatmap_completed', 0, 'result', '');
    db.prepare('INSERT INTO webhooks VALUES (?,?,?,?,?)').run('l1z2r3', 0, 'discord', 'Results', 'https://discord.com/api/webhooks/1/tok');
    db.prepare('INSERT INTO webhook_triggers VALUES (?,?,?,?)').run('l1z2r3', 0, 0, 'match_finished');
    db.close();

    const store = await createAppStore(dir);
    try {
      const lazer = store.getTournament('l1z2r3')!;
      expect(lazer).not.toBeNull();
      const stage = lazer.stages[0]!;
      expect('winCondition' in stage).toBe(false);
      expect(stage.flow).toBeNull();
      expect('freemod' in stage.slots[0]!).toBe(false);
      expect(stage.slots[0]!.freestyle).toBe(true);
      expect(stage.slots[0]!.allowedMods).toEqual([]);
      const lobby = stage.matches[0]!;
      expect(lobby.type).toBe('lobby');
      expect(lobby.refereeIds).toEqual([777]);
      expect('scoreRed' in lobby.result).toBe(false);
      expect('winner' in lobby.result.beatmaps[0]!).toBe(false);
      expect(lazer.automation.beatmap_completed).toEqual([{ type: 'result' }]);
      expect(lazer.webhooks).toEqual([
        { kind: 'discord', name: 'Results', url: 'https://discord.com/api/webhooks/1/tok', triggers: ['match_finished'] },
      ]);
    } finally {
      store.close();
    }
  });
});

function seedV6Database(dbPath: string, options: { includeOptionalColumns: boolean }): void {
  const db = new DatabaseSync(dbPath);
  try {
  const tracingCol = options.includeOptionalColumns ? 'source_tracing INTEGER NOT NULL DEFAULT 0,' : '';
  const modeCol = options.includeOptionalColumns ? 'mode TEXT,' : '';
  const sourceCol = options.includeOptionalColumns ? 'source TEXT,' : '';
  db.exec(`
    PRAGMA user_version = 6;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE events (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, at TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE runtime_logs (id TEXT PRIMARY KEY, at TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE lobby_log_sessions (session_id TEXT PRIMARY KEY, match_name TEXT NOT NULL, room_id TEXT, transport TEXT NOT NULL, best_of INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE tournaments (
      id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, name TEXT NOT NULL, abbreviation TEXT NOT NULL,
      platform TEXT NOT NULL, mode TEXT NOT NULL, team_size INTEGER NOT NULL, revision INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, source_provider TEXT, source_remote_id TEXT,
      source_remote_revision TEXT, source_etag TEXT, ${tracingCol} source_imported_at TEXT
    );
    CREATE TABLE teams (tournament_id TEXT NOT NULL, id INTEGER NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, captain_user_id INTEGER, seed INTEGER, PRIMARY KEY (tournament_id, id));
    CREATE TABLE team_members (tournament_id TEXT NOT NULL, team_id INTEGER NOT NULL, position INTEGER NOT NULL, user_id INTEGER NOT NULL, username TEXT NOT NULL, PRIMARY KEY (tournament_id, team_id, position));
    CREATE TABLE stages (tournament_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, order_index INTEGER NOT NULL, type TEXT NOT NULL, best_of INTEGER NOT NULL, win_condition TEXT NOT NULL, win_by_rule_id TEXT NOT NULL, PRIMARY KEY (tournament_id, id));
    CREATE TABLE stage_groups (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY (tournament_id, stage_id, id));
    CREATE TABLE stage_group_teams (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, group_id TEXT NOT NULL, position INTEGER NOT NULL, team_id INTEGER NOT NULL, PRIMARY KEY (tournament_id, stage_id, group_id, position));
    CREATE TABLE mappool_slots (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, label TEXT NOT NULL, category TEXT NOT NULL, beatmap_id INTEGER NOT NULL, ruleset_id INTEGER, required_mods TEXT NOT NULL, allowed_mods TEXT NOT NULL, freestyle INTEGER NOT NULL, freemod INTEGER NOT NULL, note TEXT, PRIMARY KEY (tournament_id, stage_id, id));
    CREATE TABLE mappool_slot_beatmaps (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, slot_id TEXT NOT NULL, id INTEGER NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, mapper TEXT NOT NULL, difficulty_name TEXT NOT NULL, ${modeCol} beatmapset_id INTEGER, beatmap_url TEXT NOT NULL, cover_url TEXT NOT NULL, PRIMARY KEY (tournament_id, stage_id, slot_id));
    CREATE TABLE flows (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (tournament_id, stage_id));
    CREATE TABLE flow_phases (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, action TEXT NOT NULL, count_per_team INTEGER NOT NULL, phase_order TEXT NOT NULL, PRIMARY KEY (tournament_id, stage_id, position));
    CREATE TABLE flow_triggers (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, subject TEXT NOT NULL, threshold INTEGER NOT NULL, repeat_every INTEGER, grant_to TEXT NOT NULL, action TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (tournament_id, stage_id, position));
    CREATE TABLE matches (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, type TEXT NOT NULL, group_id TEXT, room_mode TEXT NOT NULL, team_red_id INTEGER, team_blue_id INTEGER, scheduled_at TEXT NOT NULL, notes TEXT, result_score_red INTEGER NOT NULL, result_score_blue INTEGER NOT NULL, result_room_ids TEXT NOT NULL, result_active_room_id INTEGER, ${sourceCol} PRIMARY KEY (tournament_id, stage_id, id));
    CREATE TABLE match_teams (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, match_id TEXT NOT NULL, position INTEGER NOT NULL, team_id INTEGER NOT NULL, PRIMARY KEY (tournament_id, stage_id, match_id, position));
    CREATE TABLE match_referees (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, match_id TEXT NOT NULL, position INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (tournament_id, stage_id, match_id, position));
    CREATE TABLE match_beatmaps (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, match_id TEXT NOT NULL, position INTEGER NOT NULL, slot_label TEXT NOT NULL, beatmap_id INTEGER, winner TEXT, PRIMARY KEY (tournament_id, stage_id, match_id, position));
    CREATE TABLE match_beatmap_scores (tournament_id TEXT NOT NULL, stage_id TEXT NOT NULL, match_id TEXT NOT NULL, beatmap_position INTEGER NOT NULL, position INTEGER NOT NULL, user_id INTEGER, username TEXT NOT NULL, score INTEGER NOT NULL, passed INTEGER NOT NULL, PRIMARY KEY (tournament_id, stage_id, match_id, beatmap_position, position));
    CREATE TABLE automation_messages (tournament_id TEXT NOT NULL, trigger TEXT NOT NULL, position INTEGER NOT NULL, action_type TEXT NOT NULL, template TEXT NOT NULL, PRIMARY KEY (tournament_id, trigger, position));
    CREATE TABLE webhooks (tournament_id TEXT NOT NULL, position INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (tournament_id, position));
    CREATE TABLE webhook_triggers (tournament_id TEXT NOT NULL, webhook_position INTEGER NOT NULL, position INTEGER NOT NULL, trigger TEXT NOT NULL, PRIMARY KEY (tournament_id, webhook_position, position));
  `);

  db.prepare(
    options.includeOptionalColumns
      ? 'INSERT INTO tournaments VALUES (?,7,?,?,?,?,?,3,?,?,?,?,?,?,1,?)'
      : 'INSERT INTO tournaments VALUES (?,7,?,?,?,?,?,3,?,?,?,?,?,?,?)',
  ).run(
    't1a2b3',
    'V6 Cup',
    'V6C',
    'stable',
    'osu',
    2,
    '2026-04-01T00:00:00.000Z',
    '2026-04-10T00:00:00.000Z',
    'mayumi',
    'mayumi:V6C',
    null,
    null,
    '2026-04-01T00:00:00.000Z',
  );
  db.prepare('INSERT INTO teams VALUES (?,?,?,?,?,?)').run('t1a2b3', 0, 0, 'Alpha', 1001, 1);
  db.prepare('INSERT INTO teams VALUES (?,?,?,?,?,?)').run('t1a2b3', 1, 1, 'Beta', 2001, 2);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?,?)').run('t1a2b3', 0, 0, 1001, 'AlphaCap');
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?,?)').run('t1a2b3', 1, 0, 2001, 'BetaCap');

  db.prepare('INSERT INTO stages VALUES (?,?,?,?,?,?,?,?,?)').run('t1a2b3', 'stg_g', 0, 'Groups', 0, 'group', 1, 'score_v2', 'builtin:higher-score');
  db.prepare('INSERT INTO stage_groups VALUES (?,?,?,?,?)').run('t1a2b3', 'stg_g', 'grp_a', 0, 'Group A');
  db.prepare('INSERT INTO stage_group_teams VALUES (?,?,?,?,?)').run('t1a2b3', 'stg_g', 'grp_a', 0, 0);
  db.prepare('INSERT INTO stage_group_teams VALUES (?,?,?,?,?)').run('t1a2b3', 'stg_g', 'grp_a', 1, 1);
  db.prepare('INSERT INTO flows VALUES (?,?,?,?)').run('t1a2b3', 'stg_g', 'f_g', 'Lobby');

  db.prepare('INSERT INTO stages VALUES (?,?,?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 1, 'Finals', 1, 'knockout', 5, 'score_v2', 'winby_custom_v6');
  db.prepare('INSERT INTO mappool_slots VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 'sl1', 0, 'NM1', 'NM', 501, null, '[]', '["HD"]', 1, 1, 'note');
  db.prepare(
    options.includeOptionalColumns
      ? 'INSERT INTO mappool_slot_beatmaps VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'
      : 'INSERT INTO mappool_slot_beatmaps VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    ...(options.includeOptionalColumns
      ? ['t1a2b3', 'stg_ko', 'sl1', 501, 'Song', 'Artist', 'Mapper', 'Hard', 'osu', 99, 'https://osu.ppy.sh/b/501', 'osmaref-cover://cover/t1a2b3/501.jpg']
      : ['t1a2b3', 'stg_ko', 'sl1', 501, 'Song', 'Artist', 'Mapper', 'Hard', 99, 'https://osu.ppy.sh/b/501', 'osmaref-cover://cover/t1a2b3/501.jpg']),
  );
  db.prepare('INSERT INTO flows VALUES (?,?,?,?)').run('t1a2b3', 'stg_ko', 'f_ko', 'KO');
  db.prepare('INSERT INTO flow_phases VALUES (?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 'ph_pick', 0, 'pick', 2, 'abab');
  db.prepare('INSERT INTO flow_triggers VALUES (?,?,?,?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 'tr_1', 0, 'team_two', 1, null, 'opponent', 'ban', 1);

  if (options.includeOptionalColumns) {
    db.prepare('INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      't1a2b3',
      'stg_ko',
      'legacy_ko_1',
      0,
      'match',
      null,
      'team_versus',
      0,
      1,
      '2026-05-01T12:00:00.000Z',
      'old note',
      2,
      1,
      '[901]',
      901,
      JSON.stringify({ provider: 'mayumi', stageName: 'Grand Finals', matchId: 'uuid-1', lobbyName: null, matchUrls: [] }),
    );
  } else {
    db.prepare('INSERT INTO matches VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      't1a2b3',
      'stg_ko',
      'legacy_ko_1',
      0,
      'match',
      null,
      'team_versus',
      0,
      1,
      '2026-05-01T12:00:00.000Z',
      'old note',
      2,
      1,
      '[901]',
      901,
    );
  }
  db.prepare('INSERT INTO match_beatmaps VALUES (?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 'legacy_ko_1', 0, 'NM1', 501, 'team_one');
  db.prepare('INSERT INTO match_beatmap_scores VALUES (?,?,?,?,?,?,?,?,?)').run('t1a2b3', 'stg_ko', 'legacy_ko_1', 0, 0, 0, 'Anon', 10000, 1);

  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(
    'sess_v6_1',
    '2026-05-01T12:05:00.000Z',
    JSON.stringify({
      id: 'sess_v6_1',
      tournamentId: 't1a2b3',
      matchId: 'legacy_ko_1',
      tournamentRevision: 3,
      matchName: 'Alpha vs Beta',
      teamOneId: '0',
      teamTwoId: '1',
      configSnapshot: {
        schemaVersion: 7,
        id: 't1a2b3',
        name: 'V6 Cup',
        abbreviation: 'V6C',
        platform: 'stable',
        mode: 'osu',
        teamSize: 2,
        teams: [
          { id: 0, name: 'Alpha', captainUserId: 1001, members: [{ userId: 1001, username: 'AlphaCap' }], seed: 1 },
          { id: 1, name: 'Beta', captainUserId: 2001, members: [{ userId: 2001, username: 'BetaCap' }], seed: 2 },
        ],
        stages: [
          {
            id: 'stg_ko',
            name: 'Finals',
            order: 0,
            type: 'knockout',
            groups: [],
            bestOf: 5,
            winCondition: 'score_v2',
            winByRuleId: 'winby_custom_v6',
            slots: [],
            flow: {
              id: 'f_ko',
              name: 'KO',
              phases: [{ id: 'ph_pick', action: 'pick', countPerTeam: 2, phaseOrder: 'abab' }],
              triggers: [{ id: 'tr_1', subject: 'team_two', threshold: 1, repeatEvery: null, grantTo: 'opponent', action: 'ban', count: 1 }],
            },
            matches: [
              {
                id: 'legacy_ko_1',
                type: 'match',
                groupId: null,
                teamRedId: 0,
                teamBlueId: 1,
                refereeIds: [],
                scheduledAt: '2026-05-01T12:00:00.000Z',
                roomMode: 'team_versus',
                result: { scoreRed: 2, scoreBlue: 1, roomIds: [901], activeRoomId: 901, beatmaps: [] },
              },
            ],
          },
        ],
        automation: {
          match_created: [],
          beatmap_started: [],
          beatmap_completed: [],
          match_finished: [],
          action_applied: [],
        },
        webhooks: [],
        revision: 3,
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-10T00:00:00.000Z',
        source: null,
      },
      transport: 'irc',
      status: 'active',
      bestOf: 5,
      queue: [
        { id: 'q1', stepId: 'ph_pick', kind: 'pick', side: 'team_one', index: 1, count: 1 },
        { id: 'q2', stepId: 'trigger:tr_1', kind: 'ban', side: 'team_one', index: 1, count: 1 },
      ],
      flowTriggers: [
        { id: 'tr_1', subject: 'team_two', threshold: 1, repeatEvery: null, grantTo: 'opponent', action: 'ban', count: 1 },
      ],
      triggerCounts: { tr_1: 1 },
      createdAt: '2026-05-01T11:55:00.000Z',
      updatedAt: '2026-05-01T12:05:00.000Z',
    }),
  );

  db.prepare('INSERT INTO runtime_logs VALUES (?,?,?)').run(
    'log_old',
    '2026-05-01T00:00:00.000Z',
    JSON.stringify({
      id: 'log_old',
      at: '2026-05-01T00:00:00.000Z',
      level: 'info',
      scope: 'app',
      message: 'existing v6 log',
      details: null,
    }),
  );

  } finally {
    db.close();
  }
}
