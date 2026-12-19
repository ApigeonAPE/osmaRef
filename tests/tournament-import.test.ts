import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_WIN_BY_RULE_ID,
  TOURNAMENT_ID_ALPHABET,
  TOURNAMENT_ID_PATTERN,
  createEmptyTournament,
  createTournamentId,
  parseTournamentDocument,
  toTournamentDocument,
  type ImportPreview,
  type Tournament,
} from '@osmaref/contracts';
import type { AppStore } from '../apps/desktop/src/main/store';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

const mockOpen = vi.hoisted(() => vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })));
const mockSave = vi.hoisted(() => vi.fn(async () => ({ canceled: true, filePath: undefined as string | undefined })));

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: mockOpen,
    showSaveDialog: mockSave,
  },
}));

import { TournamentImporter } from '../apps/desktop/src/main/importer';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-import-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  mockOpen.mockReset();
  mockSave.mockReset();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('tournament ids', () => {
  it('creates six-character mixed ids without the letter l', () => {
    for (let index = 0; index < 200; index += 1) {
      const id = createTournamentId();
      expect(id).toHaveLength(6);
      expect(id).toMatch(TOURNAMENT_ID_PATTERN);
      expect(id).not.toContain('l');
      expect(id).toMatch(/\d/);
      expect(id).toMatch(/[a-km-z]/);
      for (const char of id) expect(TOURNAMENT_ID_ALPHABET).toContain(char);
    }
  });

  it('always mixes a digit and a letter even with a deterministic source', () => {
    const allDigits = createTournamentId(() => 0);
    expect(allDigits).toMatch(TOURNAMENT_ID_PATTERN);
    expect(allDigits).toMatch(/[a-km-z]/);

    const allLetters = createTournamentId(() => 0.9999);
    expect(allLetters).toMatch(TOURNAMENT_ID_PATTERN);
    expect(allLetters).toMatch(/\d/);
  });

  it('uses the six-character format for new tournaments', () => {
    expect(createEmptyTournament('Test Cup').id).toMatch(TOURNAMENT_ID_PATTERN);
  });
});

describe('tournament imports and exports (v10)', () => {
  function makeImporter(withWinBy = false) {
    const tournaments = new Map<string, Tournament>();
    const store = {
      listTournaments: () => [...tournaments.values()],
      getTournament: (id: string) => tournaments.get(id) ?? null,
      saveTournament: (tournament: Tournament) => {
        const saved: Tournament = {
          ...tournament,
          revision: tournament.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        tournaments.set(saved.id, saved);
        return saved;
      },
    } as unknown as AppStore;
    const logger = { runtime: vi.fn() } as unknown as AppLogger;
    const winby = withWinBy ? new WinByStore(tempDir()) : null;
    const importer = new TournamentImporter(store, logger, null, winby);
    return { importer, tournaments, winby };
  }

  function preview(name = 'Imported Cup'): ImportPreview {
    return {
      provider: 'file',
      remoteId: 'bracket.json',
      tournament: createEmptyTournament(name),
      winByRules: [],
      changed: true,
      issues: [],
      notes: [],
    };
  }

  it('creates a new tournament on every import instead of modifying the old one', () => {
    const { importer, tournaments } = makeImporter();

    const first = importer.apply(preview());
    const second = importer.apply(preview());

    expect(first.id).not.toBe(second.id);
    expect(first.id).toMatch(TOURNAMENT_ID_PATTERN);
    expect(second.id).toMatch(TOURNAMENT_ID_PATTERN);
    expect(tournaments.size).toBe(2);
    expect(tournaments.get(first.id)?.revision).toBe(first.revision);
  });

  it('adds a suffix when the same name is imported again', () => {
    const { importer } = makeImporter();
    expect(importer.apply(preview('Cup')).name).toBe('Cup');
    expect(importer.apply(preview('Cup')).name).toBe('Cup (2)');
    expect(importer.apply(preview('Cup')).name).toBe('Cup (3)');
  });

  it('exports v10 document stripping local fields & covers while preserving webhooks, sync and embedded winByRules', async () => {
    const { importer, tournaments, winby } = makeImporter(true);
    const rule = winby!.add('// @name Custom\n// @scoreboard enable\nexport default () => "red";');
    const t = createEmptyTournament('Export Cup');
    t.sync = { status: 'tracing', remote: { provider: 'mayumi', id: 'EC26' } };
    t.webhooks = [
      {
        kind: 'discord',
        name: 'Results',
        url: 'https://discord.com/api/webhooks/1/secret-token',
        triggers: ['match_finished'],
      },
    ];
    t.stages[0]!.winByRuleId = rule.id;
    t.stages[0]!.slots = [
      {
        category: 'NM',
        beatmapId: 1001,
        rulesetId: null,
        requiredMods: [],
        freemod: false,
        beatmap: {
          title: 'Song',
          artist: 'Artist',
          mapper: 'Mapper',
          difficultyName: 'Hard',
          beatmapsetId: 50,
          coverUrl: 'osmaref-cover://cover/abc/1001.jpg',
        },
      },
    ];
    tournaments.set(t.id, t);

    const outPath = join(tempDir(), 'exported.json');
    mockSave.mockResolvedValueOnce({ canceled: false, filePath: outPath });
    expect(await importer.exportToFile(t.id)).toBe(outPath);

    const parsed = parseTournamentDocument(JSON.parse(readFileSync(outPath, 'utf8')));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.version).toBe(10);
    expect(parsed.data.sync).toEqual({ status: 'tracing', remote: { provider: 'mayumi', id: 'EC26' } });
    expect(parsed.data.webhooks[0]?.url).toBe('https://discord.com/api/webhooks/1/secret-token');
    expect(parsed.data.stages[0]?.slots[0]?.beatmap?.coverUrl).toBeUndefined();
    expect(parsed.data.winByRules).toHaveLength(1);
    expect(parsed.data.winByRules[0]?.id).toBe(rule.id);
  });

  it('installs embedded winByRules and remaps colliding rule ids with different content', () => {
    const { importer, winby } = makeImporter(true);
    const local = winby!.add('// @name Local\n// @scoreboard enable\nexport default () => "blue";');
    const t = createEmptyTournament('Rule Import');
    t.stages[0]!.winByRuleId = local.id;

    const saved = importer.apply({
      provider: 'file',
      remoteId: 'rules.json',
      tournament: t,
      winByRules: [
        {
          id: local.id,
          name: 'Different',
          scoreboard: false,
          source: '// @name Different\n// @scoreboard disable\nexport default () => "red";',
        },
      ],
      changed: true,
      issues: [],
      notes: [],
    });
    const newId = saved.stages[0]!.winByRuleId;
    expect(newId).not.toBe(local.id);
    expect(newId).not.toBe(BUILTIN_WIN_BY_RULE_ID);
    expect(winby!.get(local.id)?.name).toBe('Local');
    expect(winby!.get(newId)?.name).toBe('Different');
  });

  it('auto-migrates a legacy v7 file to v10, keeping installed rules and resetting missing ones', async () => {
    const { importer, winby } = makeImporter(true);
    const installed = winby!.add('// @name Kept\n// @scoreboard enable\nexport default () => "red";');
    const v7Raw = {
      schemaVersion: 7,
      id: 'old123',
      name: 'Legacy v7 Cup',
      abbreviation: 'L7',
      platform: 'stable',
      mode: 'osu',
      teamSize: 2,
      teams: [
        { id: 0, name: 'Red', captainUserId: 1, members: [{ userId: 1, username: 'R' }], seed: 1 },
        { id: 1, name: 'Blue', captainUserId: 2, members: [{ userId: 2, username: 'B' }], seed: 2 },
      ],
      stages: [
        {
          id: 's1',
          name: 'Kept Rule Stage',
          order: 0,
          type: 'knockout',
          groups: [],
          bestOf: 3,
          winCondition: 'score_v2',
          winByRuleId: installed.id,
          slots: [
            {
              id: 'sl1',
              label: 'NM1',
              category: 'NM',
              beatmapId: 1001,
              beatmap: {
                id: 1001,
                title: 'Song',
                artist: 'Artist',
                mapper: 'Mapper',
                difficultyName: 'Hard',
                beatmapsetId: 10,
                beatmapUrl: 'https://osu.ppy.sh/b/1001',
                coverUrl: 'osmaref-cover://cover/old123/1001.jpg',
              },
              rulesetId: null,
              requiredMods: [],
              allowedMods: ['HD'],
              freestyle: false,
              freemod: true,
            },
          ],
          flow: {
            id: 'f1',
            name: 'Flow',
            phases: [{ id: 'p1', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }],
            triggers: [],
          },
          matches: [
            {
              id: 'legacy_m1',
              type: 'match',
              groupId: null,
              teamRedId: 0,
              teamBlueId: 1,
              refereeIds: [],
              scheduledAt: '2026-05-01T12:00:00.000Z',
              roomMode: 'team_versus',
              result: { scoreRed: 2, scoreBlue: 1, roomIds: [42], activeRoomId: 42, beatmaps: [] },
            },
          ],
        },
        {
          id: 's2',
          name: 'Missing Rule Stage',
          order: 1,
          type: 'knockout',
          groups: [],
          bestOf: 3,
          winCondition: 'score_v2',
          winByRuleId: 'missing_rule_xyz',
          slots: [],
          flow: {
            id: 'f2',
            name: 'Flow',
            phases: [{ id: 'p2', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }],
            triggers: [],
          },
          matches: [],
        },
      ],
      automation: {
        match_created: [],
        beatmap_started: [],
        beatmap_completed: [],
        match_finished: [],
        action_applied: [],
      },
      webhooks: [
        {
          kind: 'discord',
          name: 'Hook',
          url: 'https://discord.com/api/webhooks/1/tok',
          triggers: ['match_finished'],
        },
      ],
      revision: 3,
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      source: {
        provider: 'mayumi',
        remoteId: 'mayumi:L7',
        remoteRevision: null,
        etag: null,
        importedAt: '2026-04-01T00:00:00.000Z',
        tracing: true,
      },
    };
    const legacyPath = join(tempDir(), 'v7.json');
    writeFileSync(legacyPath, JSON.stringify(v7Raw), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [legacyPath] });

    const prev = await importer.importFromFile();
    expect(prev).not.toBeNull();
    expect(prev!.notes.some((n) => n.includes('Converted legacy v7'))).toBe(true);
    expect(prev!.notes.some((n) => n.includes('missing_rule_xyz'))).toBe(true);
    expect(prev!.winByRules.map((r) => r.id)).toEqual([installed.id]);
    expect(prev!.tournament.stages[0]!.winByRuleId).toBe(installed.id);
    expect(prev!.tournament.stages[1]!.winByRuleId).toBe(BUILTIN_WIN_BY_RULE_ID);
    expect(prev!.tournament.stages[0]!.slots[0]!.beatmap?.coverUrl).toBeUndefined();
    expect(prev!.tournament.webhooks[0]?.name).toBe('Hook');
    expect(prev!.tournament.sync).toEqual({
      status: 'tracing',
      remote: { provider: 'mayumi', id: 'L7' },
    });

    const saved = importer.apply(prev!);
    expect(saved.version).toBe(10);
    expect(saved.stages[0]!.matches[0]!.result).toMatchObject({ scoreRed: 2, scoreBlue: 1, roomIds: [42] });
  });

  it('rejects importing files older than v7', async () => {
    const { importer } = makeImporter();
    const legacyPath = join(tempDir(), 'v6.json');
    writeFileSync(legacyPath, JSON.stringify({ schemaVersion: 6, name: 'Very Old' }), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [legacyPath] });
    await expect(importer.importFromFile()).rejects.toThrow(/older version \(v6\)/);
  });

  it('keeps sync field when importing a valid v10 document file', async () => {
    const { importer } = makeImporter();
    const base = createEmptyTournament('Sync Keep');
    base.sync = { status: 'local', remote: { provider: 'mayumi', id: 'SK26' } };
    const doc = toTournamentDocument(base, []);
    const docPath = join(tempDir(), 'v10.json');
    writeFileSync(docPath, JSON.stringify(doc), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [docPath] });

    const prev = await importer.importFromFile();
    expect(prev).not.toBeNull();
    const saved = importer.apply(prev!);
    expect(saved.sync).toEqual({ status: 'local', remote: { provider: 'mayumi', id: 'SK26' } });
  });

  it('throws when exporting a tournament referencing a missing Win-by rule', async () => {
    const { importer, tournaments } = makeImporter(true);
    const t = createEmptyTournament('Missing Rule');
    t.stages[0]!.winByRuleId = 'custom:missing';
    tournaments.set(t.id, t);
    await expect(importer.exportToFile(t.id)).rejects.toThrow(/missing Win-by rule/);
  });

  it('installs embedded v10 winByRules end-to-end on importFromFile -> apply', async () => {
    const dir = tempDir();
    const { importer, winby } = makeImporter(true);

    const base = createEmptyTournament('Embedded Rule Cup');
    base.stages[0]!.winByRuleId = 'ext_rule_1';
    const doc = toTournamentDocument(base, [
      {
        id: 'ext_rule_1',
        name: 'Ext Rule',
        scoreboard: true,
        source: '// @name Ext Rule\n// @scoreboard enable\nexport default () => "red";',
      },
    ]);
    const filePath = join(dir, 'v10-emb.json');
    writeFileSync(filePath, JSON.stringify(doc), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [filePath] });

    const previewRes = await importer.importFromFile();
    expect(previewRes).not.toBeNull();
    expect(previewRes!.winByRules).toHaveLength(1);
    const saved = importer.apply(previewRes!);
    expect(saved.stages[0]!.winByRuleId).toBe('ext_rule_1');
    expect(winby?.get('ext_rule_1')?.name).toBe('Ext Rule');
  });

  it('suggests Import bracket.json and formats ZodError cleanly on invalid v7 files', async () => {
    const dir = tempDir();
    const { importer } = makeImporter(true);

    const bracketPath = join(dir, 'bracket.json');
    writeFileSync(bracketPath, JSON.stringify({ Rounds: [], Matches: [] }), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [bracketPath] });
    await expect(importer.importFromFile()).rejects.toThrow('use "Import bracket.json"');

    const badV7Path = join(dir, 'bad-v7.json');
    writeFileSync(
      badV7Path,
      JSON.stringify({
        schemaVersion: 7,
        name: 'Bad V7',
        abbreviation: 'BV7',
        platform: 'stable',
        mode: 'osu',
        teams: [],
        stages: [
          {
            id: 's1',
            name: 'S1',
            order: 0,
            type: 'knockout',
            groups: [],
            bestOf: 3,
            winCondition: 'score_v2',
            winByRuleId: 'builtin:higher-score',
            slots: [],
            flow: { id: 'f1', name: 'F', phases: [{ id: 'p1', action: 'pick', countPerTeam: 1, phaseOrder: 'abab' }], triggers: [] },
            matches: [],
          },
        ],
        webhooks: [{ kind: 'discord', name: 'Bad', url: 'http://insecure.example.com', triggers: [] }],
      }),
      'utf8',
    );
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [badV7Path] });
    await expect(importer.importFromFile()).rejects.toThrow(/webhooks|https/i);
  });
});
