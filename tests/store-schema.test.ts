import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  createEmptyTournament,
  emptyAutomationMessages,
  type Tournament,
} from '@osmaref/contracts';
import {
  StoreMigrationDeclinedError,
  createAppStore,
  JsonStore,
  type AppStore,
  type PendingStoreMigration,
} from '../apps/desktop/src/main/store';

const dirs: string[] = [];
const stores: AppStore[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-schema-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function store(): Promise<AppStore> {
  const instance = await createAppStore(tempDir());
  stores.push(instance);
  return instance;
}

function count(db: DatabaseSync, table: string): number {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.['n'] ?? 0);
}

function richTournament(): Tournament {
  const base = createEmptyTournament('Structured Cup');
  const stage = base.stages[0]!;
  return {
    ...base,
    abbreviation: 'SC',
    source: {
      provider: 'file',
      remoteId: 'remote-1',
      remoteRevision: null,
      etag: null,
      importedAt: '2026-01-01T00:00:00.000Z',
      tracing: true,
    },
    teams: [
      {
        id: 0,
        name: 'Alpha',
        captainUserId: 1,
        seed: 1,
        members: [
          { userId: 1, username: 'a' },
          { userId: 2, username: 'b' },
        ],
      },
      {
        id: 1,
        name: 'Beta',
        captainUserId: 3,
        seed: 2,
        members: [{ userId: 3, username: 'c' }],
      },
    ],
    automation: {
      ...emptyAutomationMessages(),
      match_created: [{ type: 'chat', template: 'hello' }],
      beatmap_completed: [{ type: 'chat', template: 'done' }, { type: 'result' }],
    },
    webhooks: [
      {
        kind: 'discord',
        name: 'hook',
        url: 'https://discord.com/api/webhooks/1/token',
        triggers: ['match_finished', 'beatmap_completed'],
      },
    ],
    stages: [
      {
        ...stage,
        type: 'group',
        groups: [{ id: 'g1', name: 'Group A', teamIds: [0, 1] }],
        slots: [
          {
            id: 'slot_nm1',
            label: 'NM1',
            category: 'NM',
            beatmapId: 101,
            beatmap: {
              id: 101,
              title: 'Title',
              artist: 'Artist',
              mapper: 'Mapper',
              difficultyName: 'Insane',
              mode: 'mania',
              beatmapsetId: 900,
              beatmapUrl: 'https://osu.ppy.sh/b/101',
              coverUrl: 'https://assets.ppy.sh/101.jpg',
            },
            rulesetId: 0,
            requiredMods: ['HD'],
            allowedMods: ['HR'],
            freestyle: false,
            freemod: true,
            note: 'pick me',
          },
          {
            id: 'slot_tb',
            label: 'TB',
            category: 'TB',
            beatmapId: 102,
            beatmap: null,
            rulesetId: null,
            requiredMods: [],
            allowedMods: [],
            freestyle: true,
            freemod: false,
          },
        ],
        flow: {
          ...stage.flow,
          phases: [
            { id: 'phase_ban', action: 'ban', countPerTeam: 1, phaseOrder: 'abab' },
            { id: 'phase_pick', action: 'pick', countPerTeam: 2, phaseOrder: 'aabb' },
          ],
          triggers: [
            {
              id: 'trigger_1',
              subject: 'team_one',
              threshold: 2,
              repeatEvery: 1,
              grantTo: 'opponent',
              action: 'ban',
              count: 1,
            },
          ],
        },
        matches: [
          {
            id: 'match_lobby',
            type: 'lobby',
            groupId: 'g1',
            refereeIds: [7, 8],
            scheduledAt: '2026-02-01T12:00:00.000Z',
            teamIds: [0, 1],
            roomMode: 'head_to_head',
            result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
            notes: 'lobby notes',
          },
          {
            id: 'match_played',
            type: 'match',
            groupId: null,
            refereeIds: [9],
            scheduledAt: '2026-02-02T12:00:00.000Z',
            teamRedId: 0,
            teamBlueId: 1,
            roomMode: 'team_versus',
            source: {
              provider: 'mayumi',
              stageName: 'Quarterfinal',
              matchId: 'a1851efc-972a-4dcd-96b7-71945b450a73',
              lobbyName: null,
              matchUrls: ['https://osu.ppy.sh/community/matches/123'],
            },
            result: {
              scoreRed: 2,
              scoreBlue: 1,
              roomIds: [7001, 7002],
              activeRoomId: 7002,
              beatmaps: [
                {
                  slotLabel: 'NM1',
                  beatmapId: 101,
                  winner: 'team_one',
                  scores: [
                    { userId: 1, username: 'a', score: 1000000, passed: true },
                    { userId: 3, username: 'c', score: 900000, passed: false },
                  ],
                },
                { slotLabel: 'TB', beatmapId: 102, winner: 'team_two', scores: [] },
              ],
            },
          },
        ],
      },
    ],
  };
}

describe('tournament revisions', () => {
  it.each(['SQLite', 'JSON'])('rejects a stale %s draft without losing newer links', async (backend) => {
    const instance = backend === 'SQLite'
      ? await createAppStore(tempDir())
      : new JsonStore(join(tempDir(), 'store.json'), 10);
    stores.push(instance);
    const draft = instance.saveTournament(richTournament());
    const current = instance.getTournament(draft.id)!;
    current.stages[0]!.matches[0]!.result.roomIds.push(7003);
    expect(instance.getTournament(draft.id)).toEqual(draft);
    const saved = instance.saveTournament(current);

    draft.name = 'Stale edit';
    expect(() => instance.saveTournament(draft)).toThrow(/revision conflict/i);
    expect(instance.getTournament(draft.id)).toEqual(saved);
    expect(saved.stages[0]!.matches[0]!.result.roomIds).toContain(7003);
    expect(instance.saveTournament(saved).revision).toBe(saved.revision + 1);
  });

  it('keeps the previous JSON revision when a write fails and permits a retry', () => {
    const file = join(tempDir(), 'store.json');
    const instance = new JsonStore(file, 10);
    stores.push(instance);
    const draft = instance.saveTournament(richTournament());
    const temporary = `${file}.${process.pid}.tmp`;
    mkdirSync(temporary);
    try {
      expect(() => instance.saveTournament({ ...draft, name: 'Edit' })).toThrow();
      expect(instance.getTournament(draft.id)).toEqual(draft);
    } finally {
      rmSync(temporary, { recursive: true });
    }
    expect(instance.saveTournament({ ...draft, name: 'Edit' }).name).toBe('Edit');
  });
});

describe('structured tournament storage', () => {
  it('round-trips a complete tournament through relational tables', async () => {
    const dir = tempDir();
    const instance = await createAppStore(dir);
    stores.push(instance);

    const saved = instance.saveTournament(richTournament());
    expect(instance.getTournament(saved.id)).toEqual(saved);
    expect(instance.listTournaments().map((entry) => entry.id)).toEqual([saved.id]);

    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    try {
      expect(count(db, 'stages')).toBe(1);
      expect(count(db, 'teams')).toBe(2);
      expect(count(db, 'team_members')).toBe(3);
      expect(count(db, 'stage_groups')).toBe(1);
      expect(count(db, 'stage_group_teams')).toBe(2);
      expect(count(db, 'mappool_slots')).toBe(2);
      expect(count(db, 'mappool_slot_beatmaps')).toBe(1);
      expect(count(db, 'flows')).toBe(1);
      expect(count(db, 'flow_phases')).toBe(2);
      expect(count(db, 'flow_triggers')).toBe(1);
      expect(count(db, 'matches')).toBe(2);
      expect(count(db, 'match_teams')).toBe(2);
      expect(count(db, 'match_referees')).toBe(3);
      expect(count(db, 'match_beatmaps')).toBe(2);
      expect(count(db, 'match_beatmap_scores')).toBe(2);
      expect(count(db, 'automation_messages')).toBe(3);
      expect(count(db, 'webhooks')).toBe(1);
      expect(count(db, 'webhook_triggers')).toBe(2);
    } finally {
      db.close();
    }
  });

  it('replaces child rows on save instead of duplicating them', async () => {
    const dir = tempDir();
    const instance = await createAppStore(dir);
    stores.push(instance);

    const first = instance.saveTournament(richTournament());
    const second = instance.saveTournament(first);
    expect(second.revision).toBe(first.revision + 1);

    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    try {
      expect(count(db, 'stages')).toBe(1);
      expect(count(db, 'team_members')).toBe(3);
      expect(count(db, 'flow_phases')).toBe(2);
      expect(count(db, 'match_beatmap_scores')).toBe(2);
    } finally {
      db.close();
    }
    expect(instance.getTournament(second.id)).toEqual(second);
  });

  it('skips unknown automation action types instead of degrading them to chat', async () => {
    const dir = tempDir();
    const instance = await createAppStore(dir);
    stores.push(instance);

    const saved = instance.saveTournament(richTournament());
    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    try {
      db.prepare(
        `INSERT INTO automation_messages (tournament_id, trigger, position, action_type, template)
         VALUES (?, 'beatmap_completed', 9, 'poll', '')`,
      ).run(saved.id);
    } finally {
      db.close();
    }

    expect(instance.getTournament(saved.id)?.automation.beatmap_completed).toEqual([
      { type: 'chat', template: 'done' },
      { type: 'result' },
    ]);
  });

  it('keeps tournaments independent and cascades child rows on delete', async () => {
    const instance = await store();
    const first = instance.saveTournament(richTournament());
    const second = instance.saveTournament(createEmptyTournament('Second Cup'));

    expect(instance.listTournaments()).toHaveLength(2);
    instance.deleteTournament(first.id);
    expect(instance.getTournament(first.id)).toBeNull();
    expect(instance.getTournament(second.id)?.name).toBe('Second Cup');
    expect(instance.listTournaments()).toHaveLength(1);
  });

  it('adds the tracing column to a database created without it', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    const saved = first.saveTournament(richTournament());
    expect(saved.source?.tracing).toBe(true);
    first.close();

    // Simulate a store written before the tracing column existed.
    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    db.exec('ALTER TABLE tournaments DROP COLUMN source_tracing;');
    db.close();

    const reopened = await createAppStore(dir);
    stores.push(reopened);
    expect(reopened.getTournament(saved.id)?.source?.tracing).toBe(false);

    const upgraded = reopened.saveTournament({
      ...richTournament(),
      id: saved.id,
      revision: saved.revision,
      name: saved.name,
    });
    expect(upgraded.source?.tracing).toBe(true);
    expect(reopened.getTournament(saved.id)?.source?.tracing).toBe(true);
  });

  it('does not invoke confirmMigration for a fresh database or normal reopen', async () => {
    const dir = tempDir();
    const confirmMigration = vi.fn(async () => true);

    const first = await createAppStore(dir, { confirmMigration });
    first.saveTournament(richTournament());
    first.close();

    const reopened = await createAppStore(dir, { confirmMigration });
    stores.push(reopened);

    expect(confirmMigration).not.toHaveBeenCalled();
  });

  it('adds the beatmap mode column to a database created without it', async () => {
    const dir = tempDir();
    const first = await createAppStore(dir);
    const saved = first.saveTournament(richTournament());
    expect(saved.stages[0]?.slots[0]?.beatmap?.mode).toBe('mania');
    first.close();

    // Simulate a store written before the mode column existed.
    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    db.exec('ALTER TABLE mappool_slot_beatmaps DROP COLUMN mode;');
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
    expect(seenPending!.items.map((item) => item.id)).toEqual(['column-mappool-beatmap-mode']);
    expect(seenPending!.items[0]!.destructive).toBe(false);

    const check = new DatabaseSync(join(dir, 'osmaRef.db'));
    try {
      const columns = check
        .prepare('PRAGMA table_info(mappool_slot_beatmaps)')
        .all()
        .map((column) => String(column['name']));
      expect(columns).not.toContain('mode');
    } finally {
      check.close();
    }

    const reopened = await createAppStore(dir, { confirmMigration: () => true });
    stores.push(reopened);
    expect(reopened.getTournament(saved.id)?.stages[0]?.slots[0]?.beatmap?.mode).toBeUndefined();

    const upgraded = reopened.saveTournament({
      ...richTournament(),
      id: saved.id,
      revision: saved.revision,
      name: saved.name,
    });
    expect(upgraded.stages[0]?.slots[0]?.beatmap?.mode).toBe('mania');
    expect(reopened.getTournament(saved.id)?.stages[0]?.slots[0]?.beatmap?.mode).toBe('mania');
  });
});
