import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { dialog } from 'electron';
import { ZodError } from 'zod';
import {
  BUILTIN_WIN_BY_RULE_ID,
  TOURNAMENT_SCHEMA_VERSION,
  convertBracketToTournament,
  convertMayumiToTournament,
  createEmptyTournament,
  createTournamentId,
  fromTournamentDocument,
  isV7TournamentInput,
  migrateV7TournamentToV10,
  parseTournament,
  parseTournamentDocument,
  toTournamentDocument,
  validateTournamentReferences,
  type EmbeddedWinByRule,
  type ImportPreview,
  type Platform,
  type Tournament,
} from '@osmaref/contracts';
import type { AppStore } from './store';
import type { AppLogger } from './logger';
import type { MayumiClient } from './mayumi-client';
import type { WinByStore } from './winby-store';

export class TournamentImporter {
  constructor(
    private readonly store: AppStore,
    private readonly logger: AppLogger,
    private readonly mayumi: MayumiClient | null = null,
    private readonly winby: WinByStore | null = null,
  ) {}

  async exportToFile(tournamentId: string): Promise<string | null> {
    const tournament = this.store.getTournament(tournamentId);
    if (!tournament) throw new Error('tournament not found');
    const embeddedRules = this.collectEmbeddedWinByRules(tournament);
    const document = toTournamentDocument(tournament, embeddedRules);
    const result = await dialog.showSaveDialog({
      title: 'Export tournament configuration',
      defaultPath: `${tournament.id}.json`,
      filters: [{ name: 'osmaRef tournament', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    writeFileSync(result.filePath, JSON.stringify(document, null, 2), 'utf8');
    this.logger.runtime('info', 'tournament', `exported "${tournament.name}" to ${result.filePath}`);
    return result.filePath;
  }

  async importFromFile(): Promise<ImportPreview | null> {
    const result = await dialog.showOpenDialog({
      title: 'Import tournament configuration',
      properties: ['openFile'],
      filters: [{ name: 'osmaRef tournament', extensions: ['json'] }],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const raw = this.readJson(file);
    const { tournament, winByRules, notes } = this.readDocument(raw, file);
    this.logger.runtime('info', 'tournament', `imported "${tournament.name}" from ${file}`);
    return this.buildPreview('file', basename(file, '.json'), tournament, winByRules, notes);
  }

  /**
   * Imports an osu! tournament client bracket. The bracket is converted to the
   * internal tournament format first; the preview then shows the converted
   * tournament together with any conversion notes.
   */
  async importBracketFromFile(): Promise<ImportPreview | null> {
    const result = await dialog.showOpenDialog({
      title: 'Import osu! tournament bracket (bracket.json)',
      properties: ['openFile'],
      filters: [{ name: 'osu! tournament bracket', extensions: ['json'] }],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    const raw = this.readJson(file);
    let converted: { tournament: Tournament; notes: string[] };
    try {
      converted = convertBracketToTournament(raw, { name: basename(file, '.json') });
    } catch (error) {
      this.logger.runtime(
        'warn',
        'tournament',
        `bracket conversion failed for ${file}: ${errorMessage(error)}`,
      );
      throw new Error(summaryMessage(error));
    }
    const { tournament, notes } = converted;
    const remoteId = `bracket:${basename(file)}`.slice(0, 200);
    const matchCount = tournament.stages.reduce((total, stage) => total + stage.matches.length, 0);
    this.logger.runtime(
      'info',
      'tournament',
      `converted bracket ${basename(file)} (${tournament.teams.length} teams, ` +
        `${tournament.stages.length} stages, ${matchCount} matches, ` +
        `${notes.length} notes)`,
    );
    return this.buildPreview('file', remoteId, tournament, [], notes);
  }

  /**
   * Reads a tournament from Mayumi and converts it.
   */
  async importFromMayumi(abbreviation: string, platform: Platform): Promise<ImportPreview> {
    if (!this.mayumi) throw new Error('the Mayumi client is not available');
    const snapshot = await this.mayumi.fetchSnapshot(abbreviation);
    const { tournament, notes } = convertMayumiToTournament(snapshot, { platform });
    tournament.sync = {
      status: 'tracing',
      remote: { provider: 'mayumi', id: abbreviation },
    };
    const matchCount = tournament.stages.reduce((total, stage) => total + stage.matches.length, 0);
    this.logger.runtime(
      'info',
      'tournament',
      `converted Mayumi ${abbreviation} (${tournament.teams.length} teams, ` +
        `${tournament.stages.length} stages, ${matchCount} matches, ${notes.length} notes)`,
    );
    return this.buildPreview('mayumi', abbreviation, tournament, [], notes);
  }

  /**
   * Applies a preview as a brand-new tournament.
   *
   * Imports never modify an existing local tournament: the id is regenerated
   * for every import, so importing the same file twice creates two entries
   * with independent revisions.
   */
  apply(preview: ImportPreview): Tournament {
    const now = new Date().toISOString();
    if (this.winby && preview.winByRules.length > 0) {
      for (const rule of preview.winByRules) {
        this.winby.validateEmbedded(rule);
      }
    }

    const name = uniqueTournamentName(
      preview.tournament.name,
      new Set(this.store.listTournaments().map((tournament) => tournament.name)),
    );
    const sync =
      preview.provider === 'mayumi'
        ? {
            status: 'tracing' as const,
            remote: { provider: 'mayumi' as const, id: preview.remoteId },
          }
        : preview.tournament.sync;
    const candidate: Tournament = {
      ...preview.tournament,
      id: createTournamentId(),
      name,
      sync,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    const checked = parseTournament(candidate);
    if (!checked.success) {
      throw new Error(summaryMessage(checked.error));
    }

    const ruleIdMap =
      this.winby && preview.winByRules.length > 0
        ? this.winby.installEmbeddedBatch(preview.winByRules)
        : new Map<string, string>();
    const stages =
      ruleIdMap.size > 0
        ? checked.data.stages.map((stage) => {
            const remapped = ruleIdMap.get(stage.winByRuleId);
            return remapped ? { ...stage, winByRuleId: remapped } : stage;
          })
        : checked.data.stages;
    const next: Tournament = { ...checked.data, stages };
    const saved = this.store.saveTournament(next);
    this.logger.runtime(
      'info',
      'tournament',
      `imported "${saved.name}" as new tournament ${saved.id} (${preview.provider}:${preview.remoteId})`,
    );
    return saved;
  }

  createBlank(name: string): Tournament {
    const created = this.store.saveTournament(createEmptyTournament(name));
    this.logger.runtime('info', 'tournament', `created blank tournament "${created.name}"`);
    return created;
  }

  private collectEmbeddedWinByRules(tournament: Tournament): EmbeddedWinByRule[] {
    const ruleIds = new Set<string>();
    for (const stage of tournament.stages) {
      if (stage.winByRuleId && stage.winByRuleId !== BUILTIN_WIN_BY_RULE_ID) {
        ruleIds.add(stage.winByRuleId);
      }
    }
    const rules: EmbeddedWinByRule[] = [];
    for (const ruleId of ruleIds) {
      const rule = this.winby?.get(ruleId);
      if (!rule) throw new Error(`missing Win-by rule "${ruleId}"`);
      rules.push({
        id: rule.id,
        name: rule.name,
        scoreboard: rule.scoreboard,
        source: rule.source,
      });
    }
    return rules;
  }

  private readJson(file: string): unknown {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      this.logger.runtime('warn', 'tournament', `could not read ${file}: ${errorMessage(error)}`);
      throw new Error('cannot read the selected file');
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      this.logger.runtime('warn', 'tournament', `invalid JSON in ${file}: ${errorMessage(error)}`);
      throw new Error('the selected file is not valid JSON');
    }
  }

  private readDocument(
    raw: unknown,
    file: string,
  ): { tournament: Tournament; winByRules: EmbeddedWinByRule[]; notes: string[] } {
    try {
      return parseDocument(raw, this.winby);
    } catch (error) {
      this.logger.runtime('warn', 'tournament', `import failed for ${file}: ${errorMessage(error)}`);
      throw new Error(summaryMessage(error));
    }
  }

  private buildPreview(
    provider: ImportPreview['provider'],
    remoteId: string,
    tournament: Tournament,
    winByRules: EmbeddedWinByRule[] = [],
    notes: string[] = [],
  ): ImportPreview {
    const issues = validateTournamentReferences(tournament).map((issue) => ({
      path: issue.path,
      message: issue.message,
    }));
    return {
      provider,
      remoteId,
      tournament,
      winByRules,
      changed: true,
      issues,
      notes,
    };
  }
}

function parseDocument(
  raw: unknown,
  winby: WinByStore | null,
): {
  tournament: Tournament;
  winByRules: EmbeddedWinByRule[];
  notes: string[];
} {
  if (isV7TournamentInput(raw)) {
    const migrated = migrateV7TournamentToV10(raw, {
      preserveLocalCoverUrls: false,
      resolveWinByRule: (ruleId) => {
        const rule = winby?.get(ruleId);
        if (!rule) return null;
        return {
          id: rule.id,
          name: rule.name,
          scoreboard: rule.scoreboard,
          source: rule.source,
        };
      },
    });
    const document = toTournamentDocument(migrated.tournament, migrated.winByRules);
    const checked = parseTournamentDocument(document);
    if (!checked.success) {
      const details = checked.error.issues
        .slice(0, 8)
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n');
      throw new Error(`migrated v7 tournament is invalid:\n${details}`);
    }
    if (winby && checked.data.winByRules.length > 0) {
      for (const rule of checked.data.winByRules) winby.validateEmbedded(rule);
    }
    return {
      tournament: fromTournamentDocument(checked.data),
      winByRules: checked.data.winByRules,
      notes: ['Converted legacy v7 tournament file to v10.', ...migrated.notes],
    };
  }
  if (typeof raw === 'object' && raw !== null) {
    const record = raw as { schemaVersion?: unknown; version?: unknown };
    const version =
      typeof record.version === 'number'
        ? record.version
        : typeof record.schemaVersion === 'number'
          ? record.schemaVersion
          : undefined;
    if (typeof version === 'number' && version < TOURNAMENT_SCHEMA_VERSION) {
      throw new Error(
        `this file was exported by an older version (v${version}); ` +
          `version ${TOURNAMENT_SCHEMA_VERSION} does not read it. ` +
          'Re-import the original bracket or Mayumi data instead.',
      );
    }
  }
  const parsed = parseTournamentDocument(raw);
  if (!parsed.success) {
    if (looksLikeBracket(raw)) {
      throw new Error('use "Import bracket.json"');
    }
    const details = parsed.error.issues
      .slice(0, 8)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`tournament configuration is invalid:\n${details}`);
  }
  if (winby && parsed.data.winByRules.length > 0) {
    for (const rule of parsed.data.winByRules) winby.validateEmbedded(rule);
  }
  return {
    tournament: fromTournamentDocument(parsed.data),
    winByRules: parsed.data.winByRules,
    notes: [],
  };
}

function looksLikeBracket(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    !('version' in record) &&
    !('schemaVersion' in record) &&
    Array.isArray(record['Rounds']) &&
    Array.isArray(record['Matches'])
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summaryMessage(error: unknown): string {
  if (error instanceof ZodError) {
    const first = error.issues[0];
    if (first) return `${first.path.join('.') || '(root)'}: ${first.message}`;
  }
  const first = errorMessage(error)
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? 'the file could not be imported';
}

function uniqueTournamentName(desired: string, taken: Set<string>): string {
  if (!taken.has(desired)) return desired;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${desired} (${index})`.slice(0, 120);
    if (!taken.has(candidate)) return candidate;
  }
  return `${desired} (${Date.now().toString(36)})`.slice(0, 120);
}
