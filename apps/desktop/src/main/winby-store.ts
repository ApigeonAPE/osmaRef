import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  BUILTIN_WIN_BY_RULE,
  BUILTIN_WIN_BY_RULE_ID,
  WinByRuleSchema,
  parseWinByDirectives,
  type EmbeddedWinByRule,
  type WinByRule,
} from '@osmaref/contracts';
import { compileWinBySource } from './winby';

interface WinByFile {
  version: 1;
  rules: WinByRule[];
}

export class WinByStore {
  private readonly file: string;
  private rules: WinByRule[] = [];

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'win-by-rules.json');
    this.load();
  }

  list(): WinByRule[] {
    return [BUILTIN_WIN_BY_RULE, ...this.rules];
  }

  get(id: string): WinByRule | null {
    if (id === BUILTIN_WIN_BY_RULE_ID) return BUILTIN_WIN_BY_RULE;
    return this.rules.find((rule) => rule.id === id) ?? null;
  }

  add(source: string): WinByRule {
    const directives = parseWinByDirectives(source);
    if (!directives) {
      throw new Error(
        'Win-by rule must start with "// @name <name>" and "// @scoreboard <enable|disable>"',
      );
    }
    compileWinBySource(source);
    const timestamp = new Date().toISOString();
    const rule = WinByRuleSchema.parse({
      id: `winby_${randomUUID()}`,
      name: directives.name,
      scoreboard: directives.scoreboard,
      source,
      builtIn: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    this.rules.push(rule);
    this.persist();
    return rule;
  }

  /**
   * Validates an embedded Win-by rule before previewing or installing it.
   */
  validateEmbedded(rule: EmbeddedWinByRule): void {
    if (rule.id === BUILTIN_WIN_BY_RULE_ID) {
      throw new Error('embedded Win-by rule id conflicts with the built-in rule');
    }
    const directives = parseWinByDirectives(rule.source);
    if (!directives) {
      throw new Error(
        `Win-by rule "${rule.name}" must start with "// @name <name>" and "// @scoreboard <enable|disable>"`,
      );
    }
    if (directives.name !== rule.name || directives.scoreboard !== rule.scoreboard) {
      throw new Error(`Win-by rule "${rule.id}" metadata does not match its source directives`);
    }
    const existing = this.get(rule.id);
    if (
      existing &&
      existing.source === rule.source &&
      existing.name === rule.name &&
      existing.scoreboard === rule.scoreboard
    ) {
      return;
    }
    compileWinBySource(rule.source);
  }

  /**
   * Installs an embedded Win-by rule from an imported tournament document.
   * Returns the effective local rule id (remapped when an existing rule with
   * the same id has different contents).
   */
  installEmbedded(rule: EmbeddedWinByRule): string {
    return this.installEmbeddedBatch([rule]).get(rule.id) ?? rule.id;
  }

  /**
   * Validates and installs a batch of embedded Win-by rules atomically:
   * if any rule fails validation or compilation, nothing is persisted.
   */
  installEmbeddedBatch(rules: readonly EmbeddedWinByRule[]): Map<string, string> {
    const idMap = new Map<string, string>();
    if (rules.length === 0) return idMap;
    for (const rule of rules) {
      this.validateEmbedded(rule);
    }
    const timestamp = new Date().toISOString();
    const added: WinByRule[] = [];
    for (const rule of rules) {
      const existing = this.get(rule.id);
      if (
        existing &&
        existing.source === rule.source &&
        existing.name === rule.name &&
        existing.scoreboard === rule.scoreboard
      ) {
        idMap.set(rule.id, existing.id);
        continue;
      }
      const effectiveId = existing ? `winby_${randomUUID()}` : rule.id;
      const installed = WinByRuleSchema.parse({
        id: effectiveId,
        name: rule.name,
        scoreboard: rule.scoreboard,
        source: rule.source,
        builtIn: false,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      added.push(installed);
      idMap.set(rule.id, installed.id);
    }
    if (added.length > 0) {
      this.rules.push(...added);
      this.persist();
    }
    return idMap;
  }

  remove(id: string): void {
    if (id === BUILTIN_WIN_BY_RULE_ID) {
      throw new Error('the built-in Win-by rule cannot be removed');
    }
    const before = this.rules.length;
    this.rules = this.rules.filter((rule) => rule.id !== id);
    if (this.rules.length === before) throw new Error('Win-by rule not found');
    this.persist();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<WinByFile>;
      if (!Array.isArray(parsed.rules)) return;
      this.rules = parsed.rules.flatMap((value) => {
        const result = WinByRuleSchema.safeParse(value);
        if (!result.success || result.data.builtIn) return [];
        return [result.data];
      });
    } catch {
      this.rules = [];
    }
  }

  private persist(): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    const payload: WinByFile = { version: 1, rules: this.rules };
    writeFileSync(temporary, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(temporary, this.file);
  }
}
