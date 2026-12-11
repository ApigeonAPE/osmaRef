const MOD_ICON_MODULES = import.meta.glob<string>('@assets/mods/*.svg', {
  eager: true,
  import: 'default',
});

const MOD_ICONS_BY_SLUG: Record<string, string> = {};
for (const [path, url] of Object.entries(MOD_ICON_MODULES)) {
  const match = /mod-([a-z0-9-]+)\.svg$/i.exec(path);
  if (match) {
    MOD_ICONS_BY_SLUG[match[1]!.toLowerCase()] = url;
  }
}

export type ModCategory =
  | 'reduction'
  | 'increase'
  | 'automation'
  | 'conversion'
  | 'fun'
  | 'system'
  | 'other';

export const MOD_CATEGORY_ORDER: ModCategory[] = [
  'reduction',
  'increase',
  'automation',
  'conversion',
  'fun',
  'system',
  'other',
];

interface ModIconEntry {
  acronym: string;
  slug: string;
  category: Exclude<ModCategory, 'other'>;
  aliases?: string[];
}

const MOD_ENTRIES: ModIconEntry[] = [
  // #B2FF66 - difficulty reduction
  { acronym: 'EZ', slug: 'easy', category: 'reduction' },
  { acronym: 'NF', slug: 'no-fail', category: 'reduction' },
  { acronym: 'HT', slug: 'half-time', category: 'reduction' },
  { acronym: 'DC', slug: 'daycore', category: 'reduction' },
  { acronym: 'NR', slug: 'no-release', category: 'reduction' },
  { acronym: 'SR', slug: 'simplified-rhythm', category: 'reduction' },

  // #FF6666 - difficulty increase
  { acronym: 'HR', slug: 'hard-rock', category: 'increase' },
  { acronym: 'SD', slug: 'sudden-death', category: 'increase' },
  { acronym: 'PF', slug: 'perfect', category: 'increase' },
  { acronym: 'DT', slug: 'double-time', category: 'increase' },
  { acronym: 'NC', slug: 'nightcore', category: 'increase' },
  { acronym: 'HD', slug: 'hidden', category: 'increase' },
  { acronym: 'FI', slug: 'fade-in', category: 'increase' },
  { acronym: 'FL', slug: 'flashlight', category: 'increase' },
  { acronym: 'BL', slug: 'blinds', category: 'increase' },
  { acronym: 'ST', slug: 'strict-tracking', category: 'increase' },
  { acronym: 'AC', slug: 'accuracy-challenge', category: 'increase' },
  { acronym: 'CO', slug: 'cover', category: 'increase' },

  // #66CCFF - automation
  { acronym: 'SO', slug: 'spun-out', category: 'automation' },
  { acronym: 'RX', slug: 'relax', category: 'automation' },
  { acronym: 'AP', slug: 'autopilot', category: 'automation', aliases: ['relax2'] },
  { acronym: 'AT', slug: 'autoplay', category: 'automation', aliases: ['auto'] },
  { acronym: 'CN', slug: 'cinema', category: 'automation' },

  // #8C66FF - conversion
  { acronym: 'CL', slug: 'classic', category: 'conversion' },
  { acronym: 'DA', slug: 'difficulty-adjust', category: 'conversion' },
  { acronym: 'MR', slug: 'mirror', category: 'conversion' },
  { acronym: 'RD', slug: 'random', category: 'conversion' },
  { acronym: 'TP', slug: 'target-practice', category: 'conversion' },
  { acronym: 'AL', slug: 'alternate', category: 'conversion' },
  { acronym: 'SG', slug: 'single-tap', category: 'conversion' },
  { acronym: 'SW', slug: 'swap', category: 'conversion' },
  { acronym: 'CS', slug: 'constant-speed', category: 'conversion' },
  { acronym: 'HO', slug: 'hold-off', category: 'conversion' },
  { acronym: 'IN', slug: 'invert', category: 'conversion' },
  { acronym: 'DS', slug: 'dual-stages', category: 'conversion' },
  { acronym: '1K', slug: 'one-key', category: 'conversion', aliases: ['key1'] },
  { acronym: '3K', slug: 'three-keys', category: 'conversion', aliases: ['key3'] },
  { acronym: '4K', slug: 'four-keys', category: 'conversion', aliases: ['key4'] },
  { acronym: '5K', slug: 'five-keys', category: 'conversion', aliases: ['key5'] },
  { acronym: '6K', slug: 'six-keys', category: 'conversion', aliases: ['key6'] },
  { acronym: '7K', slug: 'seven-keys', category: 'conversion', aliases: ['key7'] },
  { acronym: '8K', slug: 'eight-keys', category: 'conversion', aliases: ['key8'] },
  { acronym: '9K', slug: 'nine-keys', category: 'conversion', aliases: ['key9'] },
  { acronym: '10K', slug: 'ten-keys', category: 'conversion', aliases: ['key10'] },

  // #FF66AB - fun
  { acronym: 'TR', slug: 'transform', category: 'fun' },
  { acronym: 'WG', slug: 'wiggle', category: 'fun' },
  { acronym: 'SI', slug: 'spin-in', category: 'fun' },
  { acronym: 'GR', slug: 'grow', category: 'fun' },
  { acronym: 'DF', slug: 'deflate', category: 'fun' },
  { acronym: 'WU', slug: 'wind-up', category: 'fun' },
  { acronym: 'WD', slug: 'wind-down', category: 'fun' },
  { acronym: 'TC', slug: 'traceable', category: 'fun' },
  { acronym: 'BR', slug: 'barrel-roll', category: 'fun' },
  { acronym: 'AD', slug: 'approach-different', category: 'fun' },
  { acronym: 'MU', slug: 'muted', category: 'fun' },
  { acronym: 'NS', slug: 'no-scope', category: 'fun' },
  { acronym: 'MG', slug: 'magnetised', category: 'fun' },
  { acronym: 'RP', slug: 'repel', category: 'fun' },
  { acronym: 'AS', slug: 'adaptive-speed', category: 'fun' },
  { acronym: 'FR', slug: 'freeze-frame', category: 'fun' },
  { acronym: 'BU', slug: 'bubbles', category: 'fun' },
  { acronym: 'SY', slug: 'synesthesia', category: 'fun' },
  { acronym: 'DP', slug: 'depth', category: 'fun' },
  { acronym: 'BM', slug: 'bloom', category: 'fun' },
  { acronym: 'FF', slug: 'floating-fruits', category: 'fun' },
  { acronym: 'MF', slug: 'moving-fast', category: 'fun' },
  { acronym: 'V2', slug: 'v2', category: 'fun', aliases: ['scorev2'] },

  // #FFD966 - system
  { acronym: 'TD', slug: 'touch-device', category: 'system' },
];

function normalizeModKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

const MOD_LOOKUP = new Map<
  string,
  { acronym: string; iconUrl: string; category: Exclude<ModCategory, 'other'> }
>();

for (const entry of MOD_ENTRIES) {
  const iconUrl = MOD_ICONS_BY_SLUG[entry.slug];
  if (!iconUrl) continue;
  const resolved = { acronym: entry.acronym, iconUrl, category: entry.category };
  MOD_LOOKUP.set(normalizeModKey(entry.acronym), resolved);
  MOD_LOOKUP.set(normalizeModKey(entry.slug), resolved);
  for (const alias of entry.aliases ?? []) {
    MOD_LOOKUP.set(normalizeModKey(alias), resolved);
  }
}

export interface ResolvedMod {
  label: string;
  iconUrl: string | null;
  category: ModCategory;
}

export function resolveModIcon(raw: string): ResolvedMod {
  const trimmed = raw.trim();
  const hit = MOD_LOOKUP.get(normalizeModKey(trimmed));
  if (hit) {
    return { label: hit.acronym, iconUrl: hit.iconUrl, category: hit.category };
  }
  return { label: trimmed, iconUrl: null, category: 'other' };
}
