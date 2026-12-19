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

  it('rejects importing a legacy v7 file', async () => {
    const { importer } = makeImporter();
    const legacyPath = join(tempDir(), 'v7.json');
    writeFileSync(legacyPath, JSON.stringify({ schemaVersion: 7, name: 'Old' }), 'utf8');
    mockOpen.mockResolvedValueOnce({ canceled: false, filePaths: [legacyPath] });
    await expect(importer.importFromFile()).rejects.toThrow(/older version \(v7\)/);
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
});
