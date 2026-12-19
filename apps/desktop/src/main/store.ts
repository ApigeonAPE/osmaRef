import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import type {
  LobbyLogSession,
  LobbyLogSummary,
  LogEntry,
  MatchSession,
  SessionEvent,
  Tournament,
} from '@osmaref/contracts';
import {
  AUTOMATION_TRIGGERS,
  LobbyLogSessionSchema,
  LobbyLogSummarySchema,
  LogEntrySchema,
  MatchExternalSchema,
  MatchSessionSchema,
  TournamentAccessSchema,
  isV7TournamentInput,
  migrateV7SessionToV10,
  migrateV7TournamentToV10,
  parseTournament as parseTournamentInput,
  toLobbyLogSession,
  type V7TournamentMigrationContext,
} from '@osmaref/contracts';
import {
  MIGRATION_TEAM_MAP_SCORES,
  migrateSessionRecord,
  runMigrations,
  type MigrationStore,
  type RawSessionRecord,
} from './migrations';

export interface AppStore extends MigrationStore {
  listTournaments(): Tournament[];
  getTournament(id: string): Tournament | null;
  saveTournament(tournament: Tournament): Tournament;
  deleteTournament(id: string): void;
  listSessions(): MatchSession[];
  getSession(id: string): MatchSession | null;
  saveSession(session: MatchSession): void;
  /** Removes the session only; its lobby log is kept until deleted explicitly. */
  deleteSession(id: string): void;
  appendEvent(event: SessionEvent): void;
  /** Returns the most recent events when `limit` is given. */
  listEvents(sessionId: string, limit?: number): SessionEvent[];
  appendRuntimeLog(entry: LogEntry): void;
  listRuntimeLogs(limit?: number): LogEntry[];
  countRuntimeLogs(): number;
  clearRuntimeLogs(): void;
  upsertLobbyLogSession(session: LobbyLogSession): void;
  getLobbyLogSession(sessionId: string): LobbyLogSession | null;
  listLobbyLogs(): LobbyLogSummary[];
  deleteLobbyLog(sessionId: string): void;
  close(): void;
}

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteConstructor = new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase;

/** Current persistent shape for tournaments and sessions. */
const STORE_DATA_VERSION = 7;

/** Runtime log rows kept on disk before the oldest ones are pruned. */
export const MAX_RUNTIME_LOGS = 5000;

/** How many inserts pass between two retention checks. */
const PRUNE_CHECK_INTERVAL = 100;

export interface StoreMigrationItem {
  id: string;
  destructive: boolean;
  summary: { en: string; zh: string };
  impact: { en: string; zh: string };
}

export interface PendingStoreMigration {
  dbPath: string;
  items: StoreMigrationItem[];
}

export class StoreMigrationDeclinedError extends Error {
  constructor() {
    super('Database migration was declined.');
    this.name = 'StoreMigrationDeclinedError';
  }
}

export interface MigrationDialogOptions {
  type: 'warning' | 'info';
  title: string;
  message: string;
  detail: string;
  buttons: [string, string];
  defaultId: 0;
  cancelId: 1;
  noLink: true;
}

const TEAM_MAP_SCORES_MIGRATION_ITEM: StoreMigrationItem = {
  id: MIGRATION_TEAM_MAP_SCORES,
  destructive: false,
  summary: {
    en: 'Update legacy session score field names (teamValues -> teamMapScores).',
    zh: '更新旧版房间会话中的队伍计分字段名（teamValues -> teamMapScores）。',
  },
  impact: {
    en: 'Existing match results and session history are preserved; old teamScores counters are removed.',
    zh: '保留现有比赛结果与会话历史，移除已废弃的会话级 teamScores 计数。',
  },
};

export function formatMigrationDialog(
  pending: PendingStoreMigration,
  language: 'en' | 'zh-CN',
): MigrationDialogOptions {
  const destructive = pending.items.some((item) => item.destructive);
  if (language === 'zh-CN') {
    const sections = pending.items.map(
      (item) => `将要升级：${item.summary.zh}\n影响范围：${item.impact.zh}`,
    );
    return {
      type: destructive ? 'warning' : 'info',
      title: '数据库升级',
      message: '本地数据库需要升级后才能继续启动。',
      detail: [...sections, `数据库文件：${pending.dbPath}`].join('\n\n'),
      buttons: ['确定', '退出'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
  }
  const sections = pending.items.map(
    (item) => `Upgrade: ${item.summary.en}\nImpact: ${item.impact.en}`,
  );
  return {
    type: destructive ? 'warning' : 'info',
    title: 'Database upgrade',
    message: 'The local database requires an upgrade before starting.',
    detail: [...sections, `Database file: ${pending.dbPath}`].join('\n\n'),
    buttons: ['Confirm', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
}

function tableColumns(db: SqliteDatabase, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => String(column['name'])),
  );
}

function inspectPendingSqliteMigrations(
  DatabaseSync: SqliteConstructor,
  path: string,
): PendingStoreMigration {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row['name'])),
    );
    const versionRow = db.prepare('PRAGMA user_version').get();
    const dataVersion = Number(versionRow?.['user_version'] ?? 0);

    if (dataVersion === 0 && tables.size === 0) {
      return { dbPath: path, items: [] };
    }

    if (dataVersion === 6) {
      return {
        dbPath: path,
        items: [
          {
            id: 'store-schema-upgrade-v6-to-v7',
            destructive: false,
            summary: {
              en: 'Upgrade database schema from v6 to v7 (tournament format v10).',
              zh: '将数据库结构从 v6 升级到 v7（赛事格式 v10）。',
            },
            impact: {
              en: 'Existing tournaments, room sessions, and logs will be migrated and preserved.',
              zh: '现有赛事配置、房间会话和日志将自动迁移并保留。',
            },
          },
        ],
      };
    }

    if (dataVersion < STORE_DATA_VERSION) {
      return {
        dbPath: path,
        items: [
          {
            id: 'store-schema-upgrade',
            destructive: true,
            summary: {
              en: `Upgrade database schema from v${dataVersion} to v${STORE_DATA_VERSION} and rebuild tournament tables.`,
              zh: `将数据库结构从 v${dataVersion} 升级到 v${STORE_DATA_VERSION} 并重建赛事表。`,
            },
            impact: {
              en: 'Older tournaments and room sessions will be discarded. Runtime logs are kept.',
              zh: '此前的赛事配置和房间会话将被清空，运行日志会保留。',
            },
          },
        ],
      };
    }

    const items: StoreMigrationItem[] = [];

    if (tables.has('sessions')) {
      const applied = tables.has('migrations')
        ? db
            .prepare('SELECT 1 AS present FROM migrations WHERE id = ?')
            .get(MIGRATION_TEAM_MAP_SCORES) !== undefined
        : false;
      if (!applied) {
        const sessionRows = db.prepare('SELECT data FROM sessions').all();
        const needsRewrite = sessionRows.some((row) => {
          try {
            return migrateSessionRecord(JSON.parse(String(row['data']))).changed;
          } catch {
            return false;
          }
        });
        if (needsRewrite) {
          items.push(TEAM_MAP_SCORES_MIGRATION_ITEM);
        }
      }
    }

    return { dbPath: path, items };
  } finally {
    db.close();
  }
}

function inspectPendingJsonMigrations(path: string): PendingStoreMigration {
  const items: StoreMigrationItem[] = [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      dataVersion?: unknown;
      migrations?: unknown;
      sessions?: unknown;
    };
    const dataVersion = typeof parsed.dataVersion === 'number' ? parsed.dataVersion : 0;
    if (dataVersion === 6) {
      items.push({
        id: 'store-schema-upgrade-v6-to-v7',
        destructive: false,
        summary: {
          en: 'Upgrade database schema from v6 to v7 (tournament format v10).',
          zh: '将数据库结构从 v6 升级到 v7（赛事格式 v10）。',
        },
        impact: {
          en: 'Existing tournaments, room sessions, and logs will be migrated and preserved.',
          zh: '现有赛事配置、房间会话和日志将自动迁移并保留。',
        },
      });
      return { dbPath: path, items };
    }
    if (dataVersion > 0 && dataVersion < STORE_DATA_VERSION) {
      items.push({
        id: 'store-schema-upgrade',
        destructive: true,
        summary: {
          en: `Upgrade database schema from v${dataVersion} to v${STORE_DATA_VERSION} and rebuild tournament tables.`,
          zh: `将数据库结构从 v${dataVersion} 升级到 v${STORE_DATA_VERSION} 并重建赛事表。`,
        },
        impact: {
          en: 'Older tournaments and room sessions will be discarded. Runtime logs are kept.',
          zh: '此前的赛事配置和房间会话将被清空，运行日志会保留。',
        },
      });
      return { dbPath: path, items };
    }
    const applied =
      Array.isArray(parsed.migrations) &&
      parsed.migrations.includes(MIGRATION_TEAM_MAP_SCORES);
    if (!applied && Array.isArray(parsed.sessions)) {
      const needsRewrite = parsed.sessions.some((entry) => migrateSessionRecord(entry).changed);
      if (needsRewrite) {
        items.push(TEAM_MAP_SCORES_MIGRATION_ITEM);
      }
    }
  } catch {
    // Let JsonStore handle unreadable snapshots as before.
  }
  return { dbPath: path, items };
}

export interface AppStoreOptions {
  /** Retention limit for runtime logs; tests use a small value. */
  maxRuntimeLogs?: number;
  /** Called before applying pending schema/data migrations to an existing store. */
  confirmMigration?: (pending: PendingStoreMigration) => Promise<boolean> | boolean;
}

/**
 * SQLite-backed store with a JSON fallback.
 *
 * `node:sqlite` ships with modern Electron, so no native module rebuild is
 * needed. If it is unavailable (older runtime), behaviour degrades to an atomic
 * JSON snapshot without losing the API.
 */
export async function createAppStore(
  dataDir: string,
  options: AppStoreOptions = {},
): Promise<AppStore> {
  mkdirSync(dataDir, { recursive: true });
  const maxRuntimeLogs = options.maxRuntimeLogs ?? MAX_RUNTIME_LOGS;
  const path = join(dataDir, 'osmaRef.db');
  if (!isBuiltin('node:sqlite')) {
    // Never hide an existing database behind a separate, empty snapshot.
    if (lstatSync(path, { throwIfNoEntry: false })) {
      throw new Error(`SQLite is unavailable. Open ${path} with a SQLite-enabled build of osmaRef.`);
    }
    const jsonPath = join(dataDir, 'osmaRef-store.json');
    if (existsSync(jsonPath) && options.confirmMigration) {
      const pending = inspectPendingJsonMigrations(jsonPath);
      if (pending.items.length > 0 && !(await options.confirmMigration(pending))) {
        throw new StoreMigrationDeclinedError();
      }
    }
    const store = new JsonStore(jsonPath, maxRuntimeLogs);
    runMigrations(store);
    return store;
  }

  let db: SqliteDatabase | undefined;
  try {
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: SqliteConstructor };
    if (existsSync(path) && options.confirmMigration) {
      const pending = inspectPendingSqliteMigrations(DatabaseSync, path);
      if (pending.items.length > 0 && !(await options.confirmMigration(pending))) {
        throw new StoreMigrationDeclinedError();
      }
    }
    db = new DatabaseSync(path);
    return new SqliteStore(db, maxRuntimeLogs);
  } catch (error) {
    if (error instanceof StoreMigrationDeclinedError) throw error;
    // Closing rolls back any uncommitted schema changes and migrations.
    db?.close();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not open SQLite database ${path}: ${detail}. Back up the data directory before attempting recovery.`,
      { cause: error },
    );
  }
}

function checkRevision(expected: number, current: number | undefined): void {
  if (current !== undefined && current !== expected) {
    throw new Error('Tournament revision conflict: reload the latest tournament and reapply your edits.');
  }
}

class SqliteStore implements AppStore {
  private runtimeLogAppends = 0;

  constructor(private readonly db: SqliteDatabase, private readonly maxRuntimeLogs: number) {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id, at);
      CREATE TABLE IF NOT EXISTS runtime_logs (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runtime_logs_at ON runtime_logs(at);
      CREATE TABLE IF NOT EXISTS lobby_log_sessions (
        session_id TEXT PRIMARY KEY,
        match_name TEXT NOT NULL,
        room_id TEXT,
        transport TEXT NOT NULL,
        best_of INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const row = this.db.prepare('PRAGMA user_version').get();
    const dataVersion = Number(row?.['user_version'] ?? 0);
    if (dataVersion === 6) {
      const rawTournaments = readRawV6Tournaments(this.db);
      const migratedTournaments: Tournament[] = [];
      const tournamentContexts = new Map<string, V7TournamentMigrationContext>();
      const warnings: string[] = [];

      for (const rawTournament of rawTournaments) {
        const rawId = String(rawTournament['id'] ?? '(unknown)');
        try {
          const migrated = migrateV7TournamentToV10(rawTournament, {
            preserveLocalCoverUrls: true,
          });
          migratedTournaments.push(migrated.tournament);
          tournamentContexts.set(migrated.tournament.id, migrated.context);
          for (const note of migrated.notes) {
            warnings.push(`tournament ${rawId}: ${note}`);
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          warnings.push(`skipped unreadable v6 tournament ${rawId}: ${detail}`);
        }
      }

      dropTournamentTables(this.db);
      createTournamentTables(this.db);
      for (const tournament of migratedTournaments) {
        insertTournament(this.db, tournament);
      }

      const sessionRows = this.db.prepare('SELECT id, data FROM sessions').all();
      const updateSessionStmt = this.db.prepare('UPDATE sessions SET data = ? WHERE id = ?');
      let migratedSessions = 0;
      for (const sessionRow of sessionRows) {
        const sessionId = String(sessionRow['id']);
        try {
          const parsed = JSON.parse(String(sessionRow['data'])) as unknown;
          const step1 = migrateSessionRecord(parsed);
          const step2 = migrateV7SessionToV10(step1.data, tournamentContexts);
          if (step1.changed || step2.changed) {
            updateSessionStmt.run(JSON.stringify(step2.data), sessionId);
          }
          migratedSessions += 1;
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          warnings.push(`could not migrate v6 session ${sessionId}: ${detail}`);
        }
      }

      this.db.exec(`PRAGMA user_version = ${STORE_DATA_VERSION};`);
      const now = new Date().toISOString();
      this.appendRuntimeLog({
        id: `upgrade_${Date.now()}`,
        at: now,
        level: 'info',
        scope: 'store',
        message: `upgraded store data from v6 to v${STORE_DATA_VERSION}; migrated ${migratedTournaments.length} tournament(s) and ${migratedSessions} session(s)`,
        details: null,
      });
      warnings.forEach((warning, index) => {
        this.appendRuntimeLog({
          id: `upgrade_warn_${Date.now()}_${index}`,
          at: now,
          level: 'warn',
          scope: 'store',
          message: warning,
          details: null,
        });
      });
    } else if (dataVersion < STORE_DATA_VERSION) {
      // Databases older than v6 cannot be reliably migrated field by field.
      const upgraded = dataVersion > 0;
      dropTournamentTables(this.db);
      createTournamentTables(this.db);
      this.db.exec('DELETE FROM sessions;');
      this.db.exec(`PRAGMA user_version = ${STORE_DATA_VERSION};`);
      if (upgraded) {
        this.appendRuntimeLog({
          id: `upgrade_${Date.now()}`,
          at: new Date().toISOString(),
          level: 'warn',
          scope: 'store',
          message: `upgraded store data to v${STORE_DATA_VERSION}; tournaments and sessions from older versions were discarded`,
          details: null,
        });
      }
    } else {
      createTournamentTables(this.db);
    }
    this.pruneRuntimeLogs();
    runMigrations(this);
    this.db.exec('COMMIT; PRAGMA foreign_keys = ON;');
  }

  listTournaments(): Tournament[] {
    const rows = this.db
      .prepare('SELECT id FROM tournaments ORDER BY updated_at DESC')
      .all();
    return rows.flatMap((row) => {
      const tournament = readTournament(this.db, String(row['id']));
      return tournament ? [tournament] : [];
    });
  }

  getTournament(id: string): Tournament | null {
    return readTournament(this.db, id);
  }

  saveTournament(tournament: Tournament): Tournament {
    const next: Tournament = {
      ...tournament,
      revision: tournament.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    const validated = parseTournamentInput(next);
    if (!validated.success) {
      throw new Error(
        `tournament is invalid: ${validated.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db
        .prepare('SELECT revision FROM tournaments WHERE id = ?')
        .get(validated.data.id);
      checkRevision(tournament.revision, current ? Number(current['revision']) : undefined);
      // The cascade removes every child row; configuration writes are rare, so
      // rewriting the whole document is cheaper than diffing each table.
      this.db.prepare('DELETE FROM tournaments WHERE id = ?').run(validated.data.id);
      insertTournament(this.db, validated.data);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return validated.data;
  }

  deleteTournament(id: string): void {
    const removeSession = this.db.prepare('DELETE FROM sessions WHERE id = ?');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db.prepare('SELECT id, data FROM sessions').all() as {
        id: string;
        data: string;
      }[];
      for (const row of rows) {
        if (parseSession(row.data)?.tournamentId === id) removeSession.run(row.id);
      }
      this.db.prepare('DELETE FROM tournaments WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listSessions(): MatchSession[] {
    const rows = this.db.prepare('SELECT data FROM sessions ORDER BY updated_at DESC').all();
    return rows.flatMap((row) => {
      const session = parseSession(row.data);
      return session ? [session] : [];
    });
  }

  getSession(id: string): MatchSession | null {
    const row = this.db.prepare('SELECT data FROM sessions WHERE id = ?').get(id);
    return row ? parseSession(row.data) : null;
  }

  saveSession(session: MatchSession): void {
    this.db
      .prepare(
        'INSERT INTO sessions (id, updated_at, data) VALUES (?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data = excluded.data',
      )
      .run(session.id, session.updatedAt, JSON.stringify(session));
  }

  deleteSession(id: string): void {
    // The lobby log is intentionally not deleted with the session; it is
    // removed only through deleteLobbyLog(). Keeping the metadata alive lets
    // the Logs page still list rooms removed from the workbench.
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  appendEvent(event: SessionEvent): void {
    this.db
      .prepare('INSERT OR IGNORE INTO events (id, session_id, at, type, data) VALUES (?, ?, ?, ?, ?)')
      .run(event.id, event.sessionId, event.at, event.type, JSON.stringify(event));
  }

  listEvents(sessionId: string, limit = 0): SessionEvent[] {
    const rows =
      limit > 0
        ? this.db
            .prepare(
              'SELECT data FROM events WHERE session_id = ? ORDER BY at DESC, rowid DESC LIMIT ?',
            )
            .all(sessionId, limit)
        : this.db
            .prepare('SELECT data FROM events WHERE session_id = ? ORDER BY at ASC, rowid ASC')
            .all(sessionId);
    const events = rows.flatMap((row) => {
      try {
        return [JSON.parse(String(row.data)) as SessionEvent];
      } catch {
        return [];
      }
    });
    return limit > 0 ? events.reverse() : events;
  }

  appendRuntimeLog(entry: LogEntry): void {
    this.db
      .prepare('INSERT OR IGNORE INTO runtime_logs (id, at, data) VALUES (?, ?, ?)')
      .run(entry.id, entry.at, JSON.stringify(entry));
    this.runtimeLogAppends += 1;
    if (
      this.maxRuntimeLogs <= PRUNE_CHECK_INTERVAL ||
      this.runtimeLogAppends % PRUNE_CHECK_INTERVAL === 0
    ) {
      this.pruneRuntimeLogs();
    }
  }

  listRuntimeLogs(limit = 0): LogEntry[] {
    const rows =
      limit > 0
        ? this.db
            .prepare('SELECT data FROM runtime_logs ORDER BY at DESC, rowid DESC LIMIT ?')
            .all(limit)
        : this.db.prepare('SELECT data FROM runtime_logs ORDER BY at ASC, rowid ASC').all();
    const entries = rows.flatMap((row) => {
      const entry = parseRuntimeLog(row.data);
      return entry ? [entry] : [];
    });
    return limit > 0 ? entries.reverse() : entries;
  }

  countRuntimeLogs(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM runtime_logs').get();
    return Number(row?.['count'] ?? 0);
  }

  clearRuntimeLogs(): void {
    this.db.exec('DELETE FROM runtime_logs;');
  }

  /** Drops the oldest rows above the retention limit. */
  private pruneRuntimeLogs(): void {
    const excess = this.countRuntimeLogs() - this.maxRuntimeLogs;
    if (excess <= 0) return;
    this.db
      .prepare(
        'DELETE FROM runtime_logs WHERE rowid IN ' +
          '(SELECT rowid FROM runtime_logs ORDER BY at ASC, rowid ASC LIMIT ?)',
      )
      .run(excess);
  }

  upsertLobbyLogSession(session: LobbyLogSession): void {
    // IRC chat channels are not multiplayer rooms and must not appear in the
    // room log list.
    if (session.roomId !== null && !/^\d+$/.test(session.roomId)) return;
    this.db
      .prepare(
        'INSERT INTO lobby_log_sessions ' +
          '(session_id, match_name, room_id, transport, best_of, status, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(session_id) DO UPDATE SET ' +
          'match_name = excluded.match_name, ' +
          'room_id = COALESCE(excluded.room_id, lobby_log_sessions.room_id), ' +
          'transport = excluded.transport, best_of = excluded.best_of, ' +
          'status = excluded.status, updated_at = excluded.updated_at',
      )
      .run(
        session.sessionId,
        session.matchName,
        session.roomId,
        session.transport,
        session.bestOf,
        session.status,
        session.createdAt,
        session.updatedAt,
      );
  }

  getLobbyLogSession(sessionId: string): LobbyLogSession | null {
    const row = this.db
      .prepare(
        'SELECT session_id, match_name, room_id, transport, best_of, status, created_at, updated_at ' +
          'FROM lobby_log_sessions WHERE session_id = ?',
      )
      .get(sessionId);
    return row ? parseLobbyLogSessionRow(row) : null;
  }

  listLobbyLogs(): LobbyLogSummary[] {
    this.backfillLobbyLogSessions();
    const rows = this.db
      .prepare(
        'SELECT s.session_id, s.match_name, s.room_id, s.transport, s.best_of, s.status, ' +
          's.created_at, s.updated_at, COUNT(e.id) AS entry_count, MAX(e.at) AS last_entry_at ' +
          'FROM lobby_log_sessions s JOIN events e ON e.session_id = s.session_id ' +
          'GROUP BY s.session_id ORDER BY last_entry_at DESC',
      )
      .all();
    return rows.flatMap((row) => {
      const parsed = LobbyLogSummarySchema.safeParse({
        sessionId: String(row['session_id']),
        matchName: String(row['match_name']),
        roomId: row['room_id'] === null || row['room_id'] === undefined ? null : String(row['room_id']),
        transport: row['transport'],
        bestOf: Number(row['best_of']),
        status: row['status'],
        createdAt: String(row['created_at']),
        updatedAt: String(row['updated_at']),
        entryCount: Number(row['entry_count']),
        lastEntryAt: String(row['last_entry_at']),
      });
      return parsed.success ? [parsed.data] : [];
    });
  }

  deleteLobbyLog(sessionId: string): void {
    this.db.prepare('DELETE FROM events WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM lobby_log_sessions WHERE session_id = ?').run(sessionId);
  }

  private backfillLobbyLogSessions(): void {
    this.db
      .prepare("DELETE FROM lobby_log_sessions WHERE room_id IS NOT NULL AND room_id NOT GLOB '[0-9]*'")
      .run();
    for (const session of this.listSessions()) {
      if (session.chatOnly) {
        this.db
          .prepare('DELETE FROM lobby_log_sessions WHERE session_id = ?')
          .run(session.id);
        continue;
      }
      if (this.getLobbyLogSession(session.id)) continue;
      const hasEvents = this.db
        .prepare('SELECT 1 AS present FROM events WHERE session_id = ? LIMIT 1')
        .get(session.id);
      if (!hasEvents) continue;
      this.upsertLobbyLogSession(toLobbyLogSession(session));
    }
  }

  rawSessions(): RawSessionRecord[] {
    const rows = this.db.prepare('SELECT id, data FROM sessions').all();
    return rows.flatMap((row) => {
      try {
        return [{ id: String(row['id']), data: JSON.parse(String(row['data'])) }];
      } catch {
        return [];
      }
    });
  }

  writeRawSession(id: string, data: unknown): void {
    this.db
      .prepare('UPDATE sessions SET data = ? WHERE id = ?')
      .run(JSON.stringify(data), id);
  }

  isMigrationApplied(id: string): boolean {
    return this.db.prepare('SELECT 1 AS present FROM migrations WHERE id = ?').get(id) !== undefined;
  }

  markMigrationApplied(id: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO migrations (id, applied_at) VALUES (?, ?)')
      .run(id, new Date().toISOString());
  }

  close(): void {
    this.db.close();
  }
}

const TOURNAMENT_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS tournaments (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    abbreviation TEXT NOT NULL,
    platform TEXT NOT NULL,
    mode TEXT NOT NULL,
    team_size INTEGER NOT NULL,
    sync_status TEXT NOT NULL,
    sync_remote_provider TEXT,
    sync_remote_id TEXT,
    sync_remote_server_url TEXT,
    access TEXT,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS teams (
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    captain_user_id INTEGER,
    seed INTEGER,
    PRIMARY KEY (tournament_id, id)
  );
  CREATE TABLE IF NOT EXISTS team_members (
    tournament_id TEXT NOT NULL,
    team_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    PRIMARY KEY (tournament_id, team_id, position),
    FOREIGN KEY (tournament_id, team_id) REFERENCES teams(tournament_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS stages (
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    win_condition TEXT,
    win_by_rule_id TEXT NOT NULL,
    has_flow INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, position)
  );
  CREATE TABLE IF NOT EXISTS stage_groups (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, id),
    FOREIGN KEY (tournament_id, stage_position) REFERENCES stages(tournament_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS stage_group_teams (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    team_id INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, group_id, position),
    FOREIGN KEY (tournament_id, stage_position, group_id) REFERENCES stage_groups(tournament_id, stage_position, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS mappool_slots (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    category TEXT NOT NULL,
    beatmap_id INTEGER NOT NULL,
    ruleset_id INTEGER,
    required_mods TEXT NOT NULL,
    allowed_mods TEXT,
    freestyle INTEGER,
    freemod INTEGER,
    PRIMARY KEY (tournament_id, stage_position, position),
    FOREIGN KEY (tournament_id, stage_position) REFERENCES stages(tournament_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS mappool_slot_beatmaps (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    slot_position INTEGER NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    mapper TEXT NOT NULL,
    difficulty_name TEXT NOT NULL,
    mode TEXT,
    beatmapset_id INTEGER,
    cover_url TEXT,
    PRIMARY KEY (tournament_id, stage_position, slot_position),
    FOREIGN KEY (tournament_id, stage_position, slot_position) REFERENCES mappool_slots(tournament_id, stage_position, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS flow_phases (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    action TEXT NOT NULL,
    count_per_team INTEGER NOT NULL,
    phase_order TEXT NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, position),
    FOREIGN KEY (tournament_id, stage_position) REFERENCES stages(tournament_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS flow_triggers (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    subject TEXT NOT NULL,
    threshold INTEGER NOT NULL,
    repeat_every INTEGER NOT NULL,
    grant_to TEXT NOT NULL,
    action TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, position),
    FOREIGN KEY (tournament_id, stage_position) REFERENCES stages(tournament_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS matches (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    type TEXT NOT NULL,
    group_id INTEGER,
    room_mode TEXT NOT NULL,
    team_red_id INTEGER,
    team_blue_id INTEGER,
    scheduled_at TEXT NOT NULL,
    result_score_red INTEGER,
    result_score_blue INTEGER,
    result_forfeit TEXT,
    result_room_ids TEXT NOT NULL,
    result_active_room_id INTEGER,
    external TEXT,
    PRIMARY KEY (tournament_id, stage_position, id),
    FOREIGN KEY (tournament_id, stage_position) REFERENCES stages(tournament_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS match_teams (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    match_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    team_id INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, match_id, position),
    FOREIGN KEY (tournament_id, stage_position, match_id) REFERENCES matches(tournament_id, stage_position, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS match_referees (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    match_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, match_id, position),
    FOREIGN KEY (tournament_id, stage_position, match_id) REFERENCES matches(tournament_id, stage_position, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS match_beatmaps (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    match_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    slot_label TEXT NOT NULL,
    beatmap_id INTEGER,
    winner TEXT,
    PRIMARY KEY (tournament_id, stage_position, match_id, position),
    FOREIGN KEY (tournament_id, stage_position, match_id) REFERENCES matches(tournament_id, stage_position, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS match_beatmap_scores (
    tournament_id TEXT NOT NULL,
    stage_position INTEGER NOT NULL,
    match_id TEXT NOT NULL,
    beatmap_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    user_id INTEGER,
    username TEXT NOT NULL,
    score INTEGER NOT NULL,
    passed INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, stage_position, match_id, beatmap_position, position),
    FOREIGN KEY (tournament_id, stage_position, match_id, beatmap_position) REFERENCES match_beatmaps(tournament_id, stage_position, match_id, position) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS automation_messages (
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    trigger TEXT NOT NULL,
    position INTEGER NOT NULL,
    action_type TEXT NOT NULL,
    template TEXT NOT NULL,
    PRIMARY KEY (tournament_id, trigger, position)
  );
  CREATE TABLE IF NOT EXISTS webhooks (
    tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (tournament_id, position)
  );
  CREATE TABLE IF NOT EXISTS webhook_triggers (
    tournament_id TEXT NOT NULL,
    webhook_position INTEGER NOT NULL,
    position INTEGER NOT NULL,
    trigger TEXT NOT NULL,
    PRIMARY KEY (tournament_id, webhook_position, position),
    FOREIGN KEY (tournament_id, webhook_position) REFERENCES webhooks(tournament_id, position) ON DELETE CASCADE
  );
`;

const TOURNAMENT_TABLES_IN_DROP_ORDER = [
  'match_beatmap_scores',
  'match_beatmaps',
  'match_referees',
  'match_teams',
  'matches',
  'flow_triggers',
  'flow_phases',
  'flows',
  'mappool_slot_beatmaps',
  'mappool_slots',
  'stage_group_teams',
  'stage_groups',
  'stages',
  'team_members',
  'teams',
  'webhook_triggers',
  'webhooks',
  'automation_messages',
  'tournaments',
];

function createTournamentTables(db: SqliteDatabase): void {
  db.exec(TOURNAMENT_TABLE_SQL);
}

function dropTournamentTables(db: SqliteDatabase): void {
  db.exec(TOURNAMENT_TABLES_IN_DROP_ORDER.map((table) => `DROP TABLE IF EXISTS ${table};`).join('\n'));
}

function parseMatchExternal(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    const parsed = MatchExternalSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseTournamentAccess(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    const parsed = TournamentAccessSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function insertTournament(db: SqliteDatabase, tournament: Tournament): void {
  db.prepare(
    `INSERT INTO tournaments (
      id, version, name, abbreviation, platform, mode, team_size,
      sync_status, sync_remote_provider, sync_remote_id, sync_remote_server_url,
      access, revision, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    tournament.id,
    tournament.version,
    tournament.name,
    tournament.abbreviation,
    tournament.platform,
    tournament.mode,
    tournament.teamSize,
    tournament.sync.status,
    tournament.sync.remote?.provider ?? null,
    tournament.sync.remote?.id ?? null,
    tournament.sync.remote?.serverUrl ?? null,
    tournament.access ? JSON.stringify(tournament.access) : null,
    tournament.revision,
    tournament.createdAt,
    tournament.updatedAt,
  );

  const teamStmt = db.prepare(
    'INSERT INTO teams (tournament_id, id, position, name, captain_user_id, seed) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const memberStmt = db.prepare(
    'INSERT INTO team_members (tournament_id, team_id, position, user_id, username) VALUES (?, ?, ?, ?, ?)',
  );
  tournament.teams.forEach((team, position) => {
    teamStmt.run(tournament.id, team.id, position, team.name, team.captainUserId, team.seed);
    team.members.forEach((member, memberPosition) => {
      memberStmt.run(tournament.id, team.id, memberPosition, member.userId, member.username);
    });
  });

  const stageStmt = db.prepare(
    'INSERT INTO stages (tournament_id, position, name, type, win_condition, win_by_rule_id, has_flow) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const groupStmt = db.prepare(
    'INSERT INTO stage_groups (tournament_id, stage_position, id, position, name) VALUES (?, ?, ?, ?, ?)',
  );
  const groupTeamStmt = db.prepare(
    'INSERT INTO stage_group_teams (tournament_id, stage_position, group_id, position, team_id) VALUES (?, ?, ?, ?, ?)',
  );
  const slotStmt = db.prepare(
    'INSERT INTO mappool_slots (tournament_id, stage_position, position, category, beatmap_id, ruleset_id, required_mods, allowed_mods, freestyle, freemod) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const beatmapStmt = db.prepare(
    'INSERT INTO mappool_slot_beatmaps (tournament_id, stage_position, slot_position, title, artist, mapper, difficulty_name, mode, beatmapset_id, cover_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const phaseStmt = db.prepare(
    'INSERT INTO flow_phases (tournament_id, stage_position, position, action, count_per_team, phase_order) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const triggerStmt = db.prepare(
    'INSERT INTO flow_triggers (tournament_id, stage_position, position, subject, threshold, repeat_every, grant_to, action, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const matchStmt = db.prepare(
    'INSERT INTO matches (tournament_id, stage_position, id, position, type, group_id, room_mode, team_red_id, team_blue_id, scheduled_at, result_score_red, result_score_blue, result_forfeit, result_room_ids, result_active_room_id, external) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const matchTeamStmt = db.prepare(
    'INSERT INTO match_teams (tournament_id, stage_position, match_id, position, team_id) VALUES (?, ?, ?, ?, ?)',
  );
  const refereeStmt = db.prepare(
    'INSERT INTO match_referees (tournament_id, stage_position, match_id, position, user_id) VALUES (?, ?, ?, ?, ?)',
  );
  const matchBeatmapStmt = db.prepare(
    'INSERT INTO match_beatmaps (tournament_id, stage_position, match_id, position, slot_label, beatmap_id, winner) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const scoreStmt = db.prepare(
    'INSERT INTO match_beatmap_scores (tournament_id, stage_position, match_id, beatmap_position, position, user_id, username, score, passed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );

  tournament.stages.forEach((stage, stagePosition) => {
    stageStmt.run(
      tournament.id,
      stagePosition,
      stage.name,
      stage.type,
      tournament.platform === 'stable' ? (stage.winCondition ?? null) : null,
      stage.winByRuleId,
      stage.flow ? 1 : 0,
    );

    if (stage.type === 'group') {
      stage.groups.forEach((group, groupPosition) => {
        groupStmt.run(tournament.id, stagePosition, group.id, groupPosition, group.name);
        group.teamIds.forEach((teamId, teamPosition) => {
          groupTeamStmt.run(tournament.id, stagePosition, group.id, teamPosition, teamId);
        });
      });
    }

    stage.slots.forEach((slot, slotPosition) => {
      slotStmt.run(
        tournament.id,
        stagePosition,
        slotPosition,
        slot.category,
        slot.beatmapId,
        slot.rulesetId,
        JSON.stringify(slot.requiredMods),
        slot.allowedMods !== undefined ? JSON.stringify(slot.allowedMods) : null,
        slot.freestyle !== undefined ? (slot.freestyle ? 1 : 0) : null,
        slot.freemod !== undefined ? (slot.freemod ? 1 : 0) : null,
      );
      if (slot.beatmap) {
        beatmapStmt.run(
          tournament.id,
          stagePosition,
          slotPosition,
          slot.beatmap.title,
          slot.beatmap.artist,
          slot.beatmap.mapper,
          slot.beatmap.difficultyName,
          slot.beatmap.mode ?? null,
          slot.beatmap.beatmapsetId,
          slot.beatmap.coverUrl ?? null,
        );
      }
    });

    if (stage.flow) {
      stage.flow.phases.forEach((phase, phasePosition) => {
        phaseStmt.run(
          tournament.id,
          stagePosition,
          phasePosition,
          phase.action,
          phase.countPerTeam,
          phase.order,
        );
      });
      stage.flow.triggers.forEach((trigger, triggerPosition) => {
        triggerStmt.run(
          tournament.id,
          stagePosition,
          triggerPosition,
          trigger.subject,
          trigger.threshold,
          trigger.repeatEvery,
          trigger.grantTo,
          trigger.action,
          trigger.count,
        );
      });
    }

    stage.matches.forEach((match, matchPosition) => {
      matchStmt.run(
        tournament.id,
        stagePosition,
        match.id,
        matchPosition,
        match.type,
        stage.type === 'knockout' ? null : match.groupId,
        match.roomMode,
        match.type === 'match' ? match.teamRedId : null,
        match.type === 'match' ? match.teamBlueId : null,
        match.scheduledAt,
        match.type === 'match' ? match.result.scoreRed : null,
        match.type === 'match' ? match.result.scoreBlue : null,
        match.type === 'match' ? (match.result.forfeit ?? null) : null,
        JSON.stringify(match.result.roomIds),
        match.result.activeRoomId,
        match.external ? JSON.stringify(match.external) : null,
      );
      if (match.type === 'lobby') {
        match.teamIds.forEach((teamId, teamPosition) => {
          matchTeamStmt.run(tournament.id, stagePosition, match.id, teamPosition, teamId);
        });
      }
      match.refereeIds.forEach((userId, refereePosition) => {
        refereeStmt.run(tournament.id, stagePosition, match.id, refereePosition, userId);
      });
      match.result.beatmaps.forEach((beatmap, beatmapPosition) => {
        matchBeatmapStmt.run(
          tournament.id,
          stagePosition,
          match.id,
          beatmapPosition,
          beatmap.slotLabel,
          beatmap.beatmapId,
          match.type === 'match' ? (beatmap as { winner: string | null }).winner : null,
        );
        beatmap.scores.forEach((score, scorePosition) => {
          scoreStmt.run(
            tournament.id,
            stagePosition,
            match.id,
            beatmapPosition,
            scorePosition,
            score.userId,
            score.username,
            score.score,
            score.passed ? 1 : 0,
          );
        });
      });
    });
  });

  const automationStmt = db.prepare(
    'INSERT INTO automation_messages (tournament_id, trigger, position, action_type, template) VALUES (?, ?, ?, ?, ?)',
  );
  for (const trigger of AUTOMATION_TRIGGERS) {
    tournament.automation[trigger].forEach((action, position) => {
      if (action.type === 'chat') {
        automationStmt.run(tournament.id, trigger, position, 'chat', action.template);
      } else if (action.type === 'result') {
        automationStmt.run(tournament.id, trigger, position, 'result', '');
      }
    });
  }

  const webhookStmt = db.prepare(
    'INSERT INTO webhooks (tournament_id, position, kind, name, url) VALUES (?, ?, ?, ?, ?)',
  );
  const webhookTriggerStmt = db.prepare(
    'INSERT INTO webhook_triggers (tournament_id, webhook_position, position, trigger) VALUES (?, ?, ?, ?)',
  );
  tournament.webhooks.forEach((webhook, webhookPosition) => {
    webhookStmt.run(tournament.id, webhookPosition, webhook.kind, webhook.name, webhook.url);
    webhook.triggers.forEach((trigger, triggerPosition) => {
      webhookTriggerStmt.run(tournament.id, webhookPosition, triggerPosition, trigger);
    });
  });
}

function readTournament(db: SqliteDatabase, id: string): Tournament | null {
  const row = db.prepare('SELECT * FROM tournaments WHERE id = ?').get(id);
  if (!row) return null;

  const platform = String(row['platform']);
  const teamRows = db.prepare('SELECT * FROM teams WHERE tournament_id = ? ORDER BY position').all(id);
  const memberRows = db
    .prepare('SELECT * FROM team_members WHERE tournament_id = ? ORDER BY team_id, position')
    .all(id);
  const membersByTeam = new Map<number, unknown[]>();
  for (const member of memberRows) {
    const teamId = Number(member['team_id']);
    const members = membersByTeam.get(teamId) ?? [];
    members.push({ userId: Number(member['user_id']), username: String(member['username']) });
    membersByTeam.set(teamId, members);
  }
  const teams = teamRows.map((team) => ({
    id: Number(team['id']),
    name: String(team['name']),
    captainUserId: team['captain_user_id'] === null ? null : Number(team['captain_user_id']),
    seed: team['seed'] === null ? null : Number(team['seed']),
    members: membersByTeam.get(Number(team['id'])) ?? [],
  }));

  const stageRows = db.prepare('SELECT * FROM stages WHERE tournament_id = ? ORDER BY position').all(id);
  const groupRows = db
    .prepare('SELECT * FROM stage_groups WHERE tournament_id = ? ORDER BY stage_position, position')
    .all(id);
  const groupTeamRows = db
    .prepare(
      'SELECT * FROM stage_group_teams WHERE tournament_id = ? ORDER BY stage_position, group_id, position',
    )
    .all(id);
  const slotRows = db
    .prepare('SELECT * FROM mappool_slots WHERE tournament_id = ? ORDER BY stage_position, position')
    .all(id);
  const beatmapRows = db
    .prepare('SELECT * FROM mappool_slot_beatmaps WHERE tournament_id = ?')
    .all(id);
  const phaseRows = db
    .prepare('SELECT * FROM flow_phases WHERE tournament_id = ? ORDER BY stage_position, position')
    .all(id);
  const triggerRows = db
    .prepare('SELECT * FROM flow_triggers WHERE tournament_id = ? ORDER BY stage_position, position')
    .all(id);
  const matchRows = db
    .prepare('SELECT * FROM matches WHERE tournament_id = ? ORDER BY stage_position, position')
    .all(id);
  const matchTeamRows = db
    .prepare('SELECT * FROM match_teams WHERE tournament_id = ? ORDER BY stage_position, match_id, position')
    .all(id);
  const refereeRows = db
    .prepare('SELECT * FROM match_referees WHERE tournament_id = ? ORDER BY stage_position, match_id, position')
    .all(id);
  const matchBeatmapRows = db
    .prepare(
      'SELECT * FROM match_beatmaps WHERE tournament_id = ? ORDER BY stage_position, match_id, position',
    )
    .all(id);
  const scoreRows = db
    .prepare(
      'SELECT * FROM match_beatmap_scores WHERE tournament_id = ? ORDER BY stage_position, match_id, beatmap_position, position',
    )
    .all(id);

  const stages = stageRows.map((stage) => {
    const stagePosition = Number(stage['position']);
    const stageType = String(stage['type']);
    const groups = groupRows
      .filter((group) => Number(group['stage_position']) === stagePosition)
      .map((group) => ({
        id: Number(group['id']),
        name: String(group['name']),
        teamIds: groupTeamRows
          .filter(
            (link) =>
              Number(link['stage_position']) === stagePosition &&
              Number(link['group_id']) === Number(group['id']),
          )
          .map((link) => Number(link['team_id'])),
      }));
    const slots = slotRows
      .filter((slot) => Number(slot['stage_position']) === stagePosition)
      .map((slot) => {
        const slotPosition = Number(slot['position']);
        const beatmap = beatmapRows.find(
          (entry) =>
            Number(entry['stage_position']) === stagePosition &&
            Number(entry['slot_position']) === slotPosition,
        );
        const parsed: Record<string, unknown> = {
          category: String(slot['category']),
          beatmapId: Number(slot['beatmap_id']),
          beatmap: beatmap
            ? {
                title: String(beatmap['title']),
                artist: String(beatmap['artist']),
                mapper: String(beatmap['mapper']),
                difficultyName: String(beatmap['difficulty_name']),
                ...(typeof beatmap['mode'] === 'string' && beatmap['mode'].length > 0
                  ? { mode: beatmap['mode'] }
                  : {}),
                beatmapsetId:
                  beatmap['beatmapset_id'] === null ? null : Number(beatmap['beatmapset_id']),
                ...(typeof beatmap['cover_url'] === 'string' && beatmap['cover_url'].length > 0
                  ? { coverUrl: beatmap['cover_url'] }
                  : {}),
              }
            : null,
          rulesetId: slot['ruleset_id'] === null ? null : Number(slot['ruleset_id']),
          requiredMods: parseStringArray(slot['required_mods']),
        };
        if (platform === 'stable') {
          if (slot['freemod'] !== null) parsed['freemod'] = Number(slot['freemod']) === 1;
        } else {
          if (slot['allowed_mods'] !== null) {
            parsed['allowedMods'] = parseStringArray(slot['allowed_mods']);
          }
          if (slot['freestyle'] !== null) parsed['freestyle'] = Number(slot['freestyle']) === 1;
        }
        return parsed;
      });
    const hasFlow = Number(stage['has_flow']) === 1;
    const flow = hasFlow
      ? {
          phases: phaseRows
            .filter((phase) => Number(phase['stage_position']) === stagePosition)
            .map((phase) => ({
              action: String(phase['action']),
              countPerTeam: Number(phase['count_per_team']),
              order: String(phase['phase_order']),
            })),
          triggers: triggerRows
            .filter((trigger) => Number(trigger['stage_position']) === stagePosition)
            .map((trigger) => ({
              subject: String(trigger['subject']),
              threshold: Number(trigger['threshold']),
              repeatEvery: Number(trigger['repeat_every']),
              grantTo: String(trigger['grant_to']),
              action: String(trigger['action']),
              count: Number(trigger['count']),
            })),
        }
      : null;
    const matches = matchRows
      .filter((match) => Number(match['stage_position']) === stagePosition)
      .map((match) => {
        const matchId = String(match['id']);
        const matchType = String(match['type']);
        const beatmaps = matchBeatmapRows
          .filter(
            (beatmap) =>
              Number(beatmap['stage_position']) === stagePosition &&
              String(beatmap['match_id']) === matchId,
          )
          .map((beatmap) => {
            const scores = scoreRows
              .filter(
                (score) =>
                  Number(score['stage_position']) === stagePosition &&
                  String(score['match_id']) === matchId &&
                  Number(score['beatmap_position']) === Number(beatmap['position']),
              )
              .map((score) => ({
                userId: score['user_id'] === null ? null : Number(score['user_id']),
                username: String(score['username']),
                score: Number(score['score']),
                passed: Number(score['passed']) === 1,
              }));
            if (matchType === 'lobby') {
              return {
                slotLabel: String(beatmap['slot_label']),
                beatmapId:
                  beatmap['beatmap_id'] === null ? null : Number(beatmap['beatmap_id']),
                scores,
              };
            }
            return {
              slotLabel: String(beatmap['slot_label']),
              beatmapId:
                beatmap['beatmap_id'] === null ? null : Number(beatmap['beatmap_id']),
              winner: beatmap['winner'] === null ? null : String(beatmap['winner']),
              scores,
            };
          });
        const base: Record<string, unknown> = {
          id: matchId,
          groupId: match['group_id'] === null ? null : Number(match['group_id']),
          refereeIds: refereeRows
            .filter(
              (referee) =>
                Number(referee['stage_position']) === stagePosition &&
                String(referee['match_id']) === matchId,
            )
            .map((referee) => Number(referee['user_id'])),
          scheduledAt: String(match['scheduled_at']),
        };
        const external = parseMatchExternal(match['external']);
        if (external !== undefined) base['external'] = external;
        if (matchType === 'lobby') {
          return {
            ...base,
            type: 'lobby',
            teamIds: matchTeamRows
              .filter(
                (link) =>
                  Number(link['stage_position']) === stagePosition &&
                  String(link['match_id']) === matchId,
              )
              .map((link) => Number(link['team_id'])),
            roomMode: String(match['room_mode']),
            result: {
              roomIds: parseNumberArray(match['result_room_ids']),
              activeRoomId:
                match['result_active_room_id'] === null
                  ? null
                  : Number(match['result_active_room_id']),
              beatmaps,
            },
          };
        }
        const result: Record<string, unknown> = {
          scoreRed: Number(match['result_score_red'] ?? 0),
          scoreBlue: Number(match['result_score_blue'] ?? 0),
          roomIds: parseNumberArray(match['result_room_ids']),
          activeRoomId:
            match['result_active_room_id'] === null
              ? null
              : Number(match['result_active_room_id']),
          beatmaps,
        };
        if (match['result_forfeit'] !== null) {
          result['forfeit'] = String(match['result_forfeit']);
        }
        return {
          ...base,
          type: 'match',
          teamRedId: Number(match['team_red_id']),
          teamBlueId: Number(match['team_blue_id']),
          roomMode: String(match['room_mode']),
          result,
        };
      });
    const stageObj: Record<string, unknown> = {
      name: String(stage['name']),
      type: stageType,
      winByRuleId: String(stage['win_by_rule_id']),
      slots,
      flow,
      matches,
    };
    if (platform === 'stable' && stage['win_condition'] !== null) {
      stageObj['winCondition'] = String(stage['win_condition']);
    }
    if (stageType === 'group') {
      stageObj['groups'] = groups;
    }
    return stageObj;
  });

  const automationRows = db
    .prepare('SELECT * FROM automation_messages WHERE tournament_id = ? ORDER BY trigger, position')
    .all(id);
  const automation: Record<string, unknown[]> = {};
  for (const trigger of AUTOMATION_TRIGGERS) automation[trigger] = [];
  for (const entry of automationRows) {
    const trigger = String(entry['trigger']);
    const messages = automation[trigger] ?? [];
    const type = String(entry['action_type']);
    if (type === 'chat') {
      messages.push({ type: 'chat', template: String(entry['template']) });
    } else if (type === 'result') {
      messages.push({ type: 'result' });
    } else {
      continue;
    }
    automation[trigger] = messages;
  }

  const webhookRows = db
    .prepare('SELECT * FROM webhooks WHERE tournament_id = ? ORDER BY position')
    .all(id);
  const webhookTriggerRows = db
    .prepare(
      'SELECT * FROM webhook_triggers WHERE tournament_id = ? ORDER BY webhook_position, position',
    )
    .all(id);
  const webhooks = webhookRows.map((webhook) => ({
    kind: String(webhook['kind']),
    name: String(webhook['name']),
    url: String(webhook['url']),
    triggers: webhookTriggerRows
      .filter(
        (entry) => Number(entry['webhook_position']) === Number(webhook['position']),
      )
      .map((entry) => String(entry['trigger'])),
  }));

  const sync: Record<string, unknown> = {
    status: String(row['sync_status']),
  };
  if (row['sync_remote_provider'] !== null && row['sync_remote_id'] !== null) {
    const remote: Record<string, unknown> = {
      provider: String(row['sync_remote_provider']),
      id: String(row['sync_remote_id']),
    };
    if (row['sync_remote_server_url'] !== null) {
      remote['serverUrl'] = String(row['sync_remote_server_url']);
    }
    sync['remote'] = remote;
  }

  const payload: Record<string, unknown> = {
    version: Number(row['version']),
    id: String(row['id']),
    name: String(row['name']),
    abbreviation: String(row['abbreviation']),
    platform,
    mode: String(row['mode']),
    teamSize: Number(row['team_size']),
    sync,
    teams,
    stages,
    automation,
    webhooks,
    revision: Number(row['revision']),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
  const access = parseTournamentAccess(row['access']);
  if (access !== undefined) payload['access'] = access;

  const parsed = parseTournamentInput(payload);
  return parsed.success ? parsed.data : null;
}

function readRawV6Tournaments(db: SqliteDatabase): Record<string, unknown>[] {
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row['name'])),
  );
  if (!tables.has('tournaments')) return [];

  const tournamentCols = tableColumns(db, 'tournaments');
  const hasSourceTracing = tournamentCols.has('source_tracing');
  const matchCols = tables.has('matches') ? tableColumns(db, 'matches') : new Set<string>();
  const hasMatchSource = matchCols.has('source');
  const beatmapCols = tables.has('mappool_slot_beatmaps')
    ? tableColumns(db, 'mappool_slot_beatmaps')
    : new Set<string>();
  const hasBeatmapMode = beatmapCols.has('mode');

  const queryAll = (table: string, sql: string, ...params: (string | number)[]) =>
    tables.has(table) ? db.prepare(sql).all(...params) : [];

  const tournamentRows = db.prepare('SELECT * FROM tournaments ORDER BY updated_at DESC').all();
  return tournamentRows.map((row) => {
    const id = String(row['id']);
    const teamRows = queryAll(
      'teams',
      'SELECT * FROM teams WHERE tournament_id = ? ORDER BY position',
      id,
    );
    const memberRows = queryAll(
      'team_members',
      'SELECT * FROM team_members WHERE tournament_id = ? ORDER BY team_id, position',
      id,
    );
    const membersByTeam = new Map<number, unknown[]>();
    for (const member of memberRows) {
      const teamId = Number(member['team_id']);
      const list = membersByTeam.get(teamId) ?? [];
      list.push({ userId: Number(member['user_id']), username: String(member['username']) });
      membersByTeam.set(teamId, list);
    }
    const teams = teamRows.map((team) => ({
      id: Number(team['id']),
      name: String(team['name']),
      captainUserId: team['captain_user_id'] === null ? null : Number(team['captain_user_id']),
      seed: team['seed'] === null ? null : Number(team['seed']),
      members: membersByTeam.get(Number(team['id'])) ?? [],
    }));

    const stageRows = queryAll(
      'stages',
      'SELECT * FROM stages WHERE tournament_id = ? ORDER BY position',
      id,
    );
    const groupRows = queryAll(
      'stage_groups',
      'SELECT * FROM stage_groups WHERE tournament_id = ? ORDER BY stage_id, position',
      id,
    );
    const groupTeamRows = queryAll(
      'stage_group_teams',
      'SELECT * FROM stage_group_teams WHERE tournament_id = ? ORDER BY stage_id, group_id, position',
      id,
    );
    const slotRows = queryAll(
      'mappool_slots',
      'SELECT * FROM mappool_slots WHERE tournament_id = ? ORDER BY stage_id, position',
      id,
    );
    const beatmapRows = queryAll(
      'mappool_slot_beatmaps',
      'SELECT * FROM mappool_slot_beatmaps WHERE tournament_id = ?',
      id,
    );
    const flowRows = queryAll('flows', 'SELECT * FROM flows WHERE tournament_id = ?', id);
    const phaseRows = queryAll(
      'flow_phases',
      'SELECT * FROM flow_phases WHERE tournament_id = ? ORDER BY stage_id, position',
      id,
    );
    const triggerRows = queryAll(
      'flow_triggers',
      'SELECT * FROM flow_triggers WHERE tournament_id = ? ORDER BY stage_id, position',
      id,
    );
    const matchRows = queryAll(
      'matches',
      'SELECT * FROM matches WHERE tournament_id = ? ORDER BY stage_id, position',
      id,
    );
    const matchTeamRows = queryAll(
      'match_teams',
      'SELECT * FROM match_teams WHERE tournament_id = ? ORDER BY stage_id, match_id, position',
      id,
    );
    const refereeRows = queryAll(
      'match_referees',
      'SELECT * FROM match_referees WHERE tournament_id = ? ORDER BY stage_id, match_id, position',
      id,
    );
    const matchBeatmapRows = queryAll(
      'match_beatmaps',
      'SELECT * FROM match_beatmaps WHERE tournament_id = ? ORDER BY stage_id, match_id, position',
      id,
    );
    const scoreRows = queryAll(
      'match_beatmap_scores',
      'SELECT * FROM match_beatmap_scores WHERE tournament_id = ? ORDER BY stage_id, match_id, beatmap_position, position',
      id,
    );

    const stages = stageRows.map((stage) => {
      const stageId = String(stage['id']);
      const groups = groupRows
        .filter((group) => String(group['stage_id']) === stageId)
        .map((group) => ({
          id: String(group['id']),
          name: String(group['name']),
          teamIds: groupTeamRows
            .filter(
              (link) =>
                String(link['stage_id']) === stageId &&
                String(link['group_id']) === String(group['id']),
            )
            .map((link) => Number(link['team_id'])),
        }));

      const slots = slotRows
        .filter((slot) => String(slot['stage_id']) === stageId)
        .map((slot) => {
          const beatmap = beatmapRows.find(
            (entry) =>
              String(entry['stage_id']) === stageId &&
              String(entry['slot_id']) === String(slot['id']),
          );
          const parsedSlot: Record<string, unknown> = {
            id: String(slot['id']),
            label: String(slot['label']),
            category: String(slot['category']),
            beatmapId: Number(slot['beatmap_id']),
            beatmap: beatmap
              ? {
                  id: Number(beatmap['id']),
                  title: String(beatmap['title']),
                  artist: String(beatmap['artist']),
                  mapper: String(beatmap['mapper']),
                  difficultyName: String(beatmap['difficulty_name']),
                  ...(hasBeatmapMode &&
                  typeof beatmap['mode'] === 'string' &&
                  beatmap['mode'].length > 0
                    ? { mode: beatmap['mode'] }
                    : {}),
                  beatmapsetId:
                    beatmap['beatmapset_id'] === null ? null : Number(beatmap['beatmapset_id']),
                  beatmapUrl: String(beatmap['beatmap_url']),
                  coverUrl: String(beatmap['cover_url']),
                }
              : null,
            rulesetId: slot['ruleset_id'] === null ? null : Number(slot['ruleset_id']),
            requiredMods: parseStringArray(slot['required_mods']),
            allowedMods: parseStringArray(slot['allowed_mods']),
            freestyle: Number(slot['freestyle']) === 1,
            freemod: Number(slot['freemod']) === 1,
          };
          if (slot['note'] !== null && slot['note'] !== undefined) {
            parsedSlot['note'] = String(slot['note']);
          }
          return parsedSlot;
        });

      const flowRow = flowRows.find((entry) => String(entry['stage_id']) === stageId);
      const flow = {
        id: flowRow ? String(flowRow['id']) : `flow_${stageId}`,
        name: flowRow ? String(flowRow['name']) : 'Match Flow',
        phases: phaseRows
          .filter((phase) => String(phase['stage_id']) === stageId)
          .map((phase) => ({
            id: String(phase['id']),
            action: String(phase['action']),
            countPerTeam: Number(phase['count_per_team']),
            phaseOrder: String(phase['phase_order']),
          })),
        triggers: triggerRows
          .filter((trigger) => String(trigger['stage_id']) === stageId)
          .map((trigger) => ({
            id: String(trigger['id']),
            subject: String(trigger['subject']),
            threshold: Number(trigger['threshold']),
            repeatEvery:
              trigger['repeat_every'] === null ? null : Number(trigger['repeat_every']),
            grantTo: String(trigger['grant_to']),
            action: String(trigger['action']),
            count: Number(trigger['count']),
          })),
      };

      const matches = matchRows
        .filter((match) => String(match['stage_id']) === stageId)
        .map((match) => {
          const matchId = String(match['id']);
          const beatmaps = matchBeatmapRows
            .filter(
              (entry) =>
                String(entry['stage_id']) === stageId && String(entry['match_id']) === matchId,
            )
            .map((entry) => ({
              slotLabel: String(entry['slot_label']),
              beatmapId: entry['beatmap_id'] === null ? null : Number(entry['beatmap_id']),
              winner: entry['winner'] === null ? null : String(entry['winner']),
              scores: scoreRows
                .filter(
                  (score) =>
                    String(score['stage_id']) === stageId &&
                    String(score['match_id']) === matchId &&
                    Number(score['beatmap_position']) === Number(entry['position']),
                )
                .map((score) => ({
                  userId: score['user_id'] === null ? null : Number(score['user_id']),
                  username: String(score['username']),
                  score: Number(score['score']),
                  passed: Number(score['passed']) === 1,
                })),
            }));
          const base: Record<string, unknown> = {
            id: matchId,
            groupId: match['group_id'] === null ? null : String(match['group_id']),
            refereeIds: refereeRows
              .filter(
                (referee) =>
                  String(referee['stage_id']) === stageId &&
                  String(referee['match_id']) === matchId,
              )
              .map((referee) => Number(referee['user_id'])),
            scheduledAt: String(match['scheduled_at']),
            result: {
              scoreRed: Number(match['result_score_red'] ?? 0),
              scoreBlue: Number(match['result_score_blue'] ?? 0),
              roomIds: parseNumberArray(match['result_room_ids']),
              activeRoomId:
                match['result_active_room_id'] === null
                  ? null
                  : Number(match['result_active_room_id']),
              beatmaps,
            },
          };
          if (hasMatchSource && typeof match['source'] === 'string' && match['source'].length > 0) {
            try {
              base['source'] = JSON.parse(match['source']);
            } catch {
              // ignore malformed legacy source JSON
            }
          }
          if (match['notes'] !== null && match['notes'] !== undefined) {
            base['notes'] = String(match['notes']);
          }
          if (match['type'] === 'lobby') {
            return {
              ...base,
              type: 'lobby',
              teamIds: matchTeamRows
                .filter(
                  (link) =>
                    String(link['stage_id']) === stageId && String(link['match_id']) === matchId,
                )
                .map((link) => Number(link['team_id'])),
              roomMode: String(match['room_mode']),
            };
          }
          return {
            ...base,
            type: 'match',
            teamRedId: Number(match['team_red_id']),
            teamBlueId: Number(match['team_blue_id']),
            roomMode: String(match['room_mode']),
          };
        });

      return {
        id: stageId,
        name: String(stage['name']),
        order: Number(stage['order_index']),
        type: String(stage['type']),
        groups,
        bestOf: Number(stage['best_of']),
        winCondition: String(stage['win_condition']),
        winByRuleId: String(stage['win_by_rule_id']),
        slots,
        flow,
        matches,
      };
    });

    const automationRows = queryAll(
      'automation_messages',
      'SELECT * FROM automation_messages WHERE tournament_id = ? ORDER BY trigger, position',
      id,
    );
    const automation: Record<string, unknown[]> = {};
    for (const trigger of AUTOMATION_TRIGGERS) automation[trigger] = [];
    for (const entry of automationRows) {
      const trigger = String(entry['trigger']);
      const messages = automation[trigger] ?? [];
      const type = String(entry['action_type']);
      if (type === 'chat') {
        messages.push({ type: 'chat', template: String(entry['template']) });
      } else if (type === 'result') {
        messages.push({ type: 'result' });
      } else {
        continue;
      }
      automation[trigger] = messages;
    }

    const webhookRows = queryAll(
      'webhooks',
      'SELECT * FROM webhooks WHERE tournament_id = ? ORDER BY position',
      id,
    );
    const webhookTriggerRows = queryAll(
      'webhook_triggers',
      'SELECT * FROM webhook_triggers WHERE tournament_id = ? ORDER BY webhook_position, position',
      id,
    );
    const webhooks = webhookRows.map((webhook) => ({
      kind: String(webhook['kind']),
      name: String(webhook['name']),
      url: String(webhook['url']),
      triggers: webhookTriggerRows
        .filter((entry) => Number(entry['webhook_position']) === Number(webhook['position']))
        .map((entry) => String(entry['trigger'])),
    }));

    const source =
      row['source_provider'] === null || row['source_provider'] === undefined
        ? null
        : {
            provider: String(row['source_provider']),
            remoteId: String(row['source_remote_id'] ?? ''),
            remoteRevision:
              row['source_remote_revision'] === null ? null : String(row['source_remote_revision']),
            etag: row['source_etag'] === null ? null : String(row['source_etag']),
            importedAt: String(row['source_imported_at'] ?? ''),
            tracing: hasSourceTracing ? Number(row['source_tracing'] ?? 0) === 1 : false,
          };

    return {
      schemaVersion: Number(row['schema_version']),
      id,
      name: String(row['name']),
      abbreviation: String(row['abbreviation']),
      platform: String(row['platform']),
      mode: String(row['mode']),
      teamSize: Number(row['team_size']),
      teams,
      stages,
      automation,
      webhooks,
      revision: Number(row['revision']),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
      source,
    };
  });
}

function parseStringArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseNumberArray(value: unknown): number[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is number => typeof entry === 'number')
      : [];
  } catch {
    return [];
  }
}

interface JsonSnapshot {
  dataVersion: number;
  tournaments: Tournament[];
  sessions: MatchSession[];
  events: SessionEvent[];
  runtimeLogs: LogEntry[];
  migrations?: string[];
  lobbyLogSessions: LobbyLogSession[];
}

export class JsonStore implements AppStore {
  private readonly file: string;
  private readonly state: JsonSnapshot;
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string, private readonly maxRuntimeLogs: number) {
    this.file = file;
    this.state = {
      dataVersion: STORE_DATA_VERSION,
      tournaments: [],
      sessions: [],
      events: [],
      runtimeLogs: [],
      lobbyLogSessions: [],
      migrations: [],
    };
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<JsonSnapshot>;
        this.state.events = parsed.events ?? [];
        this.state.runtimeLogs = parsed.runtimeLogs ?? [];
        this.state.lobbyLogSessions = parsed.lobbyLogSessions ?? [];
        this.state.migrations = parsed.migrations ?? [];
        const dataVersion = parsed.dataVersion ?? 0;
        if (dataVersion === 6) {
          const contexts = new Map<string, V7TournamentMigrationContext>();
          const tournaments: Tournament[] = [];
          const warnings: string[] = [];
          for (const rawTournament of parsed.tournaments ?? []) {
            if (isV7TournamentInput(rawTournament)) {
              try {
                const migrated = migrateV7TournamentToV10(rawTournament, {
                  preserveLocalCoverUrls: true,
                });
                tournaments.push(migrated.tournament);
                contexts.set(migrated.tournament.id, migrated.context);
                for (const note of migrated.notes) {
                  warnings.push(`tournament ${migrated.tournament.id}: ${note}`);
                }
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                warnings.push(`skipped unreadable v6 tournament: ${detail}`);
              }
            } else {
              const checked = parseTournamentInput(rawTournament);
              if (checked.success) tournaments.push(checked.data);
            }
          }
          const sessions: MatchSession[] = [];
          for (const rawSession of parsed.sessions ?? []) {
            try {
              const step1 = migrateSessionRecord(rawSession);
              const step2 = migrateV7SessionToV10(step1.data, contexts);
              const checked = MatchSessionSchema.safeParse(step2.data);
              if (checked.success) {
                sessions.push(checked.data);
              } else {
                warnings.push('skipped unreadable v6 session during JsonStore upgrade');
              }
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error);
              warnings.push(`could not migrate v6 session: ${detail}`);
            }
          }
          this.state.tournaments = tournaments;
          this.state.sessions = sessions;
          const now = new Date().toISOString();
          this.state.runtimeLogs.push({
            id: `upgrade_${Date.now()}`,
            at: now,
            level: 'info',
            scope: 'store',
            message: `upgraded store data from v6 to v${STORE_DATA_VERSION}; migrated ${tournaments.length} tournament(s) and ${sessions.length} session(s)`,
            details: null,
          });
          warnings.forEach((warning, index) => {
            this.state.runtimeLogs.push({
              id: `upgrade_warn_${Date.now()}_${index}`,
              at: now,
              level: 'warn',
              scope: 'store',
              message: warning,
              details: null,
            });
          });
          this.scheduleSave();
        } else if (dataVersion < STORE_DATA_VERSION) {
          // Databases older than v6 are discarded; both log collections survive.
          const upgraded = dataVersion > 0;
          this.state.tournaments = [];
          this.state.sessions = [];
          if (upgraded) {
            this.state.runtimeLogs.push({
              id: `upgrade_${Date.now()}`,
              at: new Date().toISOString(),
              level: 'warn',
              scope: 'store',
              message: `upgraded store data to v${STORE_DATA_VERSION}; tournaments and sessions from older versions were discarded`,
              details: null,
            });
          }
          this.scheduleSave();
        } else {
          this.state.tournaments = parsed.tournaments ?? [];
          this.state.sessions = parsed.sessions ?? [];
        }
        this.state.dataVersion = STORE_DATA_VERSION;
      } catch {
        // ignore corrupt snapshot
      }
    }
  }

  listTournaments(): Tournament[] {
    return structuredClone(this.state.tournaments).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getTournament(id: string): Tournament | null {
    return structuredClone(this.state.tournaments.find((tournament) => tournament.id === id) ?? null);
  }

  saveTournament(tournament: Tournament): Tournament {
    const next: Tournament = {
      ...tournament,
      revision: tournament.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    const validated = parseTournamentInput(next);
    if (!validated.success) {
      throw new Error('tournament is invalid');
    }
    const index = this.state.tournaments.findIndex((entry) => entry.id === validated.data.id);
    checkRevision(tournament.revision, this.state.tournaments[index]?.revision);
    // Publish the new revision only after the atomic write succeeds.
    const tournaments = [...this.state.tournaments];
    if (index === -1) tournaments.push(validated.data);
    else tournaments[index] = validated.data;
    this.flush({ ...this.state, tournaments });
    this.state.tournaments = tournaments;
    return structuredClone(validated.data);
  }

  deleteTournament(id: string): void {
    this.state.tournaments = this.state.tournaments.filter((tournament) => tournament.id !== id);
    this.state.sessions = this.state.sessions.filter((session) => session.tournamentId !== id);
    this.scheduleSave();
  }

  listSessions(): MatchSession[] {
    return [...this.state.sessions]
      .map((session) => MatchSessionSchema.safeParse(session))
      .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getSession(id: string): MatchSession | null {
    const session = this.state.sessions.find((entry) => entry.id === id);
    if (!session) return null;
    const parsed = MatchSessionSchema.safeParse(session);
    return parsed.success ? parsed.data : null;
  }

  saveSession(session: MatchSession): void {
    const parsed = MatchSessionSchema.safeParse(session);
    if (!parsed.success) {
      throw new Error('session is invalid');
    }
    const index = this.state.sessions.findIndex((entry) => entry.id === session.id);
    if (index === -1) this.state.sessions.push(parsed.data);
    else this.state.sessions[index] = parsed.data;
    this.scheduleSave();
  }

  deleteSession(id: string): void {
    // Keep events and lobby-log metadata; the room log is deleted explicitly
    // from the Logs page, not when the room is removed from the room list.
    this.state.sessions = this.state.sessions.filter((session) => session.id !== id);
    this.scheduleSave();
  }

  appendEvent(event: SessionEvent): void {
    if (this.state.events.some((entry) => entry.id === event.id)) return;
    this.state.events.push(event);
    this.scheduleSave();
  }

  listEvents(sessionId: string, limit = 0): SessionEvent[] {
    const ordered = this.state.events
      .filter((event) => event.sessionId === sessionId)
      .sort((a, b) => a.at.localeCompare(b.at));
    // Array.prototype.sort is stable, so equal timestamps keep insertion order.
    return limit > 0 ? ordered.slice(-limit) : ordered;
  }

  appendRuntimeLog(entry: LogEntry): void {
    if (this.state.runtimeLogs.some((existing) => existing.id === entry.id)) return;
    this.state.runtimeLogs.push(entry);
    if (this.state.runtimeLogs.length > this.maxRuntimeLogs) {
      this.state.runtimeLogs.splice(0, this.state.runtimeLogs.length - this.maxRuntimeLogs);
    }
    this.scheduleSave();
  }

  listRuntimeLogs(limit = 0): LogEntry[] {
    const ordered = [...this.state.runtimeLogs].sort((left, right) =>
      left.at.localeCompare(right.at),
    );
    return limit > 0 ? ordered.slice(-limit) : ordered;
  }

  countRuntimeLogs(): number {
    return this.state.runtimeLogs.length;
  }

  clearRuntimeLogs(): void {
    this.state.runtimeLogs = [];
    this.scheduleSave();
  }

  upsertLobbyLogSession(session: LobbyLogSession): void {
    if (session.roomId !== null && !/^\d+$/.test(session.roomId)) return;
    const index = this.state.lobbyLogSessions.findIndex(
      (entry) => entry.sessionId === session.sessionId,
    );
    if (index === -1) {
      this.state.lobbyLogSessions.push(session);
    } else {
      const existing = this.state.lobbyLogSessions[index]!;
      this.state.lobbyLogSessions[index] = {
        ...session,
        roomId: session.roomId ?? existing.roomId,
        createdAt: existing.createdAt,
      };
    }
    this.scheduleSave();
  }

  getLobbyLogSession(sessionId: string): LobbyLogSession | null {
    const session = this.state.lobbyLogSessions.find((entry) => entry.sessionId === sessionId);
    if (!session) return null;
    const parsed = LobbyLogSessionSchema.safeParse(session);
    return parsed.success ? parsed.data : null;
  }

  listLobbyLogs(): LobbyLogSummary[] {
    this.backfillLobbyLogSessions();
    const summaries: LobbyLogSummary[] = [];
    for (const session of this.state.lobbyLogSessions) {
      const events = this.state.events.filter((event) => event.sessionId === session.sessionId);
      if (events.length === 0) continue;
      const lastEntryAt = events.reduce(
        (latest, event) => (event.at > latest ? event.at : latest),
        events[0]!.at,
      );
      const parsed = LobbyLogSummarySchema.safeParse({
        ...session,
        entryCount: events.length,
        lastEntryAt,
      });
      if (parsed.success) summaries.push(parsed.data);
    }
    return summaries.sort((left, right) => right.lastEntryAt.localeCompare(left.lastEntryAt));
  }

  deleteLobbyLog(sessionId: string): void {
    this.state.events = this.state.events.filter((event) => event.sessionId !== sessionId);
    this.state.lobbyLogSessions = this.state.lobbyLogSessions.filter(
      (entry) => entry.sessionId !== sessionId,
    );
    this.scheduleSave();
  }

  private backfillLobbyLogSessions(): void {
    this.state.lobbyLogSessions = this.state.lobbyLogSessions.filter(
      (entry) => entry.roomId === null || /^\d+$/.test(entry.roomId),
    );
    for (const session of this.listSessions()) {
      if (session.chatOnly) {
        this.state.lobbyLogSessions = this.state.lobbyLogSessions.filter(
          (entry) => entry.sessionId !== session.id,
        );
        continue;
      }
      if (this.getLobbyLogSession(session.id)) continue;
      if (!this.state.events.some((event) => event.sessionId === session.id)) continue;
      this.upsertLobbyLogSession(toLobbyLogSession(session));
    }
  }

  rawSessions(): RawSessionRecord[] {
    return this.state.sessions.map((session) => ({
      id: (session as { id?: string }).id ?? '',
      data: session,
    }));
  }

  writeRawSession(id: string, data: unknown): void {
    const index = this.state.sessions.findIndex(
      (session) => (session as { id?: string }).id === id,
    );
    if (index === -1) return;
    this.state.sessions[index] = data as MatchSession;
    this.scheduleSave();
  }

  isMigrationApplied(id: string): boolean {
    return (this.state.migrations ?? []).includes(id);
  }

  markMigrationApplied(id: string): void {
    if (!this.state.migrations) this.state.migrations = [];
    if (this.state.migrations.includes(id)) return;
    this.state.migrations.push(id);
    this.scheduleSave();
  }

  close(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flush();
  }

  private scheduleSave(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 100);
    this.timer.unref?.();
  }

  private flush(snapshot = this.state): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(snapshot), 'utf8');
    renameSync(temporary, this.file);
  }
}

function parseSession(data: unknown): MatchSession | null {
  try {
    const parsed = MatchSessionSchema.safeParse(JSON.parse(String(data)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseRuntimeLog(data: unknown): LogEntry | null {
  try {
    const parsed = LogEntrySchema.safeParse(JSON.parse(String(data)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseLobbyLogSessionRow(row: Record<string, unknown>): LobbyLogSession | null {
  const parsed = LobbyLogSessionSchema.safeParse({
    sessionId: String(row['session_id']),
    matchName: String(row['match_name']),
    roomId: row['room_id'] === null || row['room_id'] === undefined ? null : String(row['room_id']),
    transport: row['transport'],
    bestOf: Number(row['best_of']),
    status: row['status'],
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  });
  return parsed.success ? parsed.data : null;
}