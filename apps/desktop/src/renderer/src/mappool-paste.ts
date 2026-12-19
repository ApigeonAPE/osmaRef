import {
  KNOWN_MODS,
  extractOsuId,
  type Platform,
} from '@osmaref/contracts';

export interface ParsedMappoolRow {
  beatmapId: number;
  category: string;
  requiredMods: string[];
  allowedMods: string[];
  freemod: boolean;
  freestyle: boolean;
}

const KNOWN_MOD_SET = new Set<string>(KNOWN_MODS);
const CATEGORY_PATTERN = /^(?=.*[A-Za-z])[A-Za-z0-9]{1,5}$/;
const COMBINED_SLOT_PATTERN = /^((?:[0-9]+[A-Za-z]+)|(?:[A-Za-z]+[0-9]*?[A-Za-z]))([0-9]{1,2})$/;
const SIMPLE_SLOT_PATTERN = /^([A-Za-z]{1,5})([0-9]{1,2})$/;

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitRawCells(line: string): string[] {
  const raw = line.includes('\t')
    ? line.split('\t')
    : line.includes(',')
      ? line.split(',')
      : line.trim().split(/\s{2,}/);
  return raw.map((cell) => cell.trim());
}

function splitCells(line: string): string[] {
  return splitRawCells(line).map((cell) => stripOuterQuotes(cell));
}

function stripWrappedTableQuotes(raw: string): string {
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  if (!inner.includes('"')) return inner;
  const nonEmptyLines = trimmed.split('\n').filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length === 0) return trimmed;
  const firstCells = splitRawCells(nonEmptyLines[0]!);
  const lastCells = splitRawCells(nonEmptyLines[nonEmptyLines.length - 1]!);
  const firstCell = firstCells[0] ?? '';
  const lastCell = lastCells[lastCells.length - 1] ?? '';
  const firstUnclosed =
    firstCell.startsWith('"') && !(firstCell.length >= 2 && firstCell.endsWith('"'));
  const lastUnopened =
    lastCell.endsWith('"') && !(lastCell.length >= 2 && lastCell.startsWith('"'));
  return firstUnclosed && lastUnopened ? inner : trimmed;
}

function parseBeatmapIdCell(cell: string, allowSmall: boolean): number | null {
  const trimmed = cell.trim();
  if (!trimmed) return null;
  if (/osu\.ppy\.sh|^https?:\/\//i.test(trimmed)) {
    return extractOsuId(trimmed, 'beatmap');
  }
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (allowSmall || id >= 1000) return id;
  }
  return null;
}

function parseModTokens(raw: string): {
  mods: string[];
  freemod: boolean;
  freestyle: boolean;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (upper === 'NONE' || upper === 'NOMOD' || upper === 'NO MOD' || upper === 'NM') {
    return { mods: [], freemod: false, freestyle: false };
  }

  const parts = upper
    .split(/[\s,+/|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const mods: string[] = [];
  let freemod = false;
  let freestyle = false;

  for (const part of parts) {
    if (part === 'FREEMOD' || part === 'FM') {
      freemod = true;
      continue;
    }
    if (part === 'FREESTYLE') {
      freestyle = true;
      continue;
    }
    if (part === 'NONE' || part === 'NOMOD' || part === 'NM') {
      continue;
    }
    if (KNOWN_MOD_SET.has(part)) {
      if (!mods.includes(part)) mods.push(part);
      continue;
    }
    // Packed 2-letter acronyms such as HDHR or HDDT.
    if (part.length >= 4 && part.length % 2 === 0) {
      const chunked: string[] = [];
      let allKnown = true;
      for (let i = 0; i < part.length; i += 2) {
        const pair = part.slice(i, i + 2);
        if (pair === 'FM') {
          freemod = true;
        } else if (pair !== 'NM' && KNOWN_MOD_SET.has(pair)) {
          chunked.push(pair);
        } else {
          allKnown = false;
          break;
        }
      }
      if (allKnown) {
        for (const mod of chunked) {
          if (!mods.includes(mod)) mods.push(mod);
        }
        continue;
      }
    }
    return null;
  }

  return { mods, freemod, freestyle };
}

function isExclusiveModKeyword(cell: string): boolean {
  const upper = cell.trim().toUpperCase();
  return (
    upper === 'FREEMOD' ||
    upper === 'FREESTYLE' ||
    upper === 'NONE' ||
    upper === 'NOMOD' ||
    upper === 'NO MOD'
  );
}

function extractCombinedCategory(cell: string): string | null {
  const trimmed = cell.trim();
  const simple = SIMPLE_SLOT_PATTERN.exec(trimmed);
  if (simple) return simple[1]!.toUpperCase().slice(0, 5);
  const combined = COMBINED_SLOT_PATTERN.exec(trimmed);
  if (combined) return combined[1]!.toUpperCase().slice(0, 5);
  return null;
}

export function parseMappoolTable(raw: string, platform: Platform): ParsedMappoolRow[] {
  const cleaned = stripWrappedTableQuotes(raw);
  const lines = cleaned.split('\n');
  const rows: ParsedMappoolRow[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = splitCells(line);
    const nonEmptyCount = cells.filter((cell) => cell.length > 0).length;
    if (nonEmptyCount === 0) continue;

    // 1. Locate beatmapId column (prefer osu! URL or id >= 1000, fallback to any positive integer).
    let idCol = -1;
    let beatmapId: number | null = null;
    for (let i = 0; i < cells.length; i += 1) {
      const id = parseBeatmapIdCell(cells[i]!, false);
      if (id !== null) {
        idCol = i;
        beatmapId = id;
        break;
      }
    }
    if (beatmapId === null) {
      for (let i = 0; i < cells.length; i += 1) {
        const id = parseBeatmapIdCell(cells[i]!, true);
        if (id !== null) {
          idCol = i;
          beatmapId = id;
          break;
        }
      }
    }
    if (beatmapId === null) continue;

    const usedCols = new Set<number>([idCol]);
    let category = '';

    // 2. Locate slot/category column by clear structural hints first.
    // Priority A: `<CATEGORY> \t <1..99>` (e.g. `AC \t 1`, `RC \t 6`).
    for (let i = 0; i < cells.length - 1; i += 1) {
      if (usedCols.has(i) || usedCols.has(i + 1)) continue;
      const cell = cells[i]!;
      const next = cells[i + 1]!;
      if (
        CATEGORY_PATTERN.test(cell) &&
        !isExclusiveModKeyword(cell) &&
        /^[1-9]\d?$/.test(next)
      ) {
        category = cell.toUpperCase();
        usedCols.add(i);
        usedCols.add(i + 1);
        break;
      }
    }

    // Priority B: combined label such as `NM1`, `HD2`, `4K1`.
    if (!category) {
      for (let i = 0; i < cells.length; i += 1) {
        if (usedCols.has(i)) continue;
        const extracted = extractCombinedCategory(cells[i]!);
        if (extracted) {
          category = extracted;
          usedCols.add(i);
          break;
        }
      }
    }

    // Priority C: explicit `TB`.
    if (!category) {
      for (let i = 0; i < cells.length; i += 1) {
        if (usedCols.has(i)) continue;
        if (cells[i]!.toUpperCase() === 'TB') {
          category = 'TB';
          usedCols.add(i);
          break;
        }
      }
    }

    // Priority D: 2-column row (`<category> \t <id>` or `<id> \t <category>`).
    if (!category && nonEmptyCount === 2) {
      for (let i = 0; i < cells.length; i += 1) {
        if (usedCols.has(i)) continue;
        const cell = cells[i]!;
        if (CATEGORY_PATTERN.test(cell) && !isExclusiveModKeyword(cell)) {
          category = cell.toUpperCase();
          usedCols.add(i);
          break;
        }
      }
    }

    // 3. Locate mods column from remaining cells.
    let parsedMods: { mods: string[]; freemod: boolean; freestyle: boolean } | null = null;
    for (let i = 0; i < cells.length; i += 1) {
      if (usedCols.has(i)) continue;
      const candidate = parseModTokens(cells[i]!);
      if (candidate) {
        parsedMods = candidate;
        usedCols.add(i);
        break;
      }
    }

    // 4. Fallback category from remaining short alphanumeric codes if still missing.
    if (!category) {
      for (let i = 0; i < cells.length; i += 1) {
        if (usedCols.has(i)) continue;
        const cell = cells[i]!;
        if (CATEGORY_PATTERN.test(cell) && !isExclusiveModKeyword(cell)) {
          category = cell.toUpperCase();
          usedCols.add(i);
          break;
        }
      }
    }

    const freemod =
      platform === 'stable' ? Boolean(parsedMods?.freemod || parsedMods?.freestyle) : false;
    const freestyle =
      platform === 'lazer' ? Boolean(parsedMods?.freestyle || parsedMods?.freemod) : false;
    const requiredMods = freestyle ? [] : (parsedMods?.mods ?? []);

    rows.push({
      beatmapId,
      category,
      requiredMods,
      allowedMods: [],
      freemod,
      freestyle,
    });
  }

  return rows;
}
