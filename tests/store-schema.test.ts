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
  createAppStore,
  JsonStore,
  type AppStore,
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
    sync: {
      status: 'tracing',
      remote: { provider: 'mayumi', id: 'SC26', serverUrl: 'https://sync.example.com' },
    },
    access: {
      owner: 1,
      admins: [2],
      referees: [1, 2, 3],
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
        winCondition: 'score_v2',
        groups: [{ id: 0, name: 'Group A', teamIds: [0, 1] }],
        slots: [
          {
            category: 'NM',
            beatmapId: 101,
            beatmap: {
              title: 'Title',
              artist: 'Artist',
              mapper: 'Mapper',
              difficultyName: 'Insane',
              mode: 'mania',
              beatmapsetId: 900,
              coverUrl: 'https://assets.ppy.sh/101.jpg',
            },
            rulesetId: 0,
            requiredMods: ['HD'],
            freemod: true,
          },
          {
            category: 'TB',
            beatmapId: 102,
            beatmap: null,
            rulesetId: null,
            requiredMods: [],
            freemod: false,
          },
        ],
        flow: {
          phases: [
            { action: 'ban', countPerTeam: 1, order: 'abab' },
            { action: 'pick', countPerTeam: 2, order: 'aabb' },
          ],
          triggers: [
            {
              subject: 'red',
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
            id: 'a1b2c3d4',
            type: 'lobby',
            groupId: 0,
            refereeIds: [7, 8],
            scheduledAt: '2026-02-01T12:00:00.000Z',
            teamIds: [0, 1],
            roomMode: 'head_to_head',
            result: { roomIds: [], activeRoomId: null, beatmaps: [] },
          },
          {
            id: 'b2c3d4e5',
            type: 'match',
            groupId: null,
            refereeIds: [9],
            scheduledAt: '2026-02-02T12:00:00.000Z',
            teamRedId: 0,
            teamBlueId: 1,
            roomMode: 'team_versus',
            external: {
              provider: 'mayumi',
              stageName: 'Quarterfinal',
              matchId: 'a1851efc-972a-4dcd-96b7-71945b450a73',
              lobbyName: null,
              matchUrls: ['https://osu.ppy.sh/community/matches/123'],
            },
            result: {
              scoreRed: 2,
              scoreBlue: 1,
              forfeit: 'blue',
              roomIds: [7001, 7002],
              activeRoomId: 7002,
              beatmaps: [
                {
                  slotLabel: 'NM1',
                  beatmapId: 101,
                  winner: 'red',
                  scores: [
                    { userId: 1, username: 'a', score: 1000000, passed: true },
                    { userId: 3, username: 'c', score: 900000, passed: false },
                  ],
                },
                { slotLabel: 'TB', beatmapId: 102, winner: 'blue', scores: [] },
              ],
            },
          },
        ],
      },
      {
        name: 'Pure Lobby',
        type: 'knockout',
        winCondition: 'score_v2',
        winByRuleId: 'builtin:higher-score',
        slots: [],
        flow: null,
        matches: [
          {
            id: 'c3d4e5f6',
            type: 'lobby',
            groupId: null,
            refereeIds: [],
            scheduledAt: '2026-02-03T12:00:00.000Z',
            teamIds: [0, 1],
            roomMode: 'head_to_head',
            result: {
              roomIds: [8001],
              activeRoomId: 8001,
              beatmaps: [
                {
                  slotLabel: 'NM1',
                  beatmapId: 101,
                  scores: [{ userId: 1, username: 'a', score: 500000, passed: true }],
                },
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

describe('structured tournament storage (v7 SQLite / v10 model)', () => {
  it('round-trips a complete v10 tournament including null flow and lobby results', async () => {
    const dir = tempDir();
    const instance = await createAppStore(dir);
    stores.push(instance);

    const saved = instance.saveTournament(richTournament());
    const reloaded = instance.getTournament(saved.id);
    expect(reloaded).toEqual(saved);
    expect(reloaded?.stages[1]?.type).toBe('knockout');
    expect('groups' in reloaded!.stages[1]!).toBe(false);
    expect(reloaded?.stages[1]?.flow).toBeNull();
    expect('scoreRed' in reloaded!.stages[1]!.matches[0]!.result).toBe(false);
    expect('winner' in reloaded!.stages[1]!.matches[0]!.result.beatmaps[0]!).toBe(false);
    expect(instance.listTournaments().map((entry) => entry.id)).toEqual([saved.id]);

    const db = new DatabaseSync(join(dir, 'osmaRef.db'));
    try {
      expect(count(db, 'stages')).toBe(2);
      expect(count(db, 'teams')).toBe(2);
      expect(count(db, 'team_members')).toBe(3);
      expect(count(db, 'stage_groups')).toBe(1);
      expect(count(db, 'stage_group_teams')).toBe(2);
      expect(count(db, 'mappool_slots')).toBe(2);
      expect(count(db, 'mappool_slot_beatmaps')).toBe(1);
      expect(count(db, 'flow_phases')).toBe(2);
      expect(count(db, 'flow_triggers')).toBe(1);
      expect(count(db, 'matches')).toBe(3);
      expect(count(db, 'match_teams')).toBe(4);
      expect(count(db, 'match_referees')).toBe(3);
      expect(count(db, 'match_beatmaps')).toBe(3);
      expect(count(db, 'match_beatmap_scores')).toBe(3);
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
      expect(count(db, 'stages')).toBe(2);
      expect(count(db, 'team_members')).toBe(3);
      expect(count(db, 'flow_phases')).toBe(2);
      expect(count(db, 'match_beatmap_scores')).toBe(3);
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

  it('round-trips a lazer tournament without winCondition or freemod', async () => {
    const instance = await store();
    const lazer = createEmptyTournament('Lazer Cup');
    lazer.platform = 'lazer';
    delete lazer.stages[0]!.winCondition;
    lazer.stages[0]!.slots = [
      {
        category: 'FM',
        beatmapId: 500,
        beatmap: null,
        rulesetId: null,
        requiredMods: [],
        allowedMods: ['HD', 'HR'],
        freestyle: false,
      },
    ];
    const saved = instance.saveTournament(lazer);
    const reloaded = instance.getTournament(saved.id)!;
    expect('winCondition' in reloaded.stages[0]!).toBe(false);
    expect('freemod' in reloaded.stages[0]!.slots[0]!).toBe(false);
    expect(reloaded.stages[0]!.slots[0]!.allowedMods).toEqual(['HD', 'HR']);
    expect(reloaded.stages[0]!.slots[0]!.freestyle).toBe(false);
  });

  it('round-trips osmaref sync metadata and lazer freestyle-only slots', async () => {
    const instance = await store();
    const lazer = createEmptyTournament('Sync Lazer Cup');
    lazer.platform = 'lazer';
    lazer.sync = {
      status: 'sync',
      remote: { provider: 'osmaref', id: 'remote_1', serverUrl: 'https://sync.example.com' },
    };
    delete lazer.stages[0]!.winCondition;
    lazer.stages[0]!.slots = [
      {
        category: 'FS',
        beatmapId: 501,
        beatmap: null,
        rulesetId: null,
        requiredMods: [],
        freestyle: true,
      },
    ];
    const saved = instance.saveTournament(lazer);
    const reloaded = instance.getTournament(saved.id)!;
    expect(reloaded.sync).toEqual(lazer.sync);
    expect(reloaded.stages[0]!.slots[0]!.freestyle).toBe(true);
    expect('allowedMods' in reloaded.stages[0]!.slots[0]!).toBe(false);
  });
});
