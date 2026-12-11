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

interface ModIconEntry {
  acronym: string;
  slug: string;
  aliases?: string[];
}

const MOD_ENTRIES: ModIconEntry[] = [
  { acronym: 'AC', slug: 'accuracy-challenge' },
  { acronym: 'AS', slug: 'adaptive-speed' },
  { acronym: 'AL', slug: 'alternate' },
  { acronym: 'AD', slug: 'approach-different' },
  { acronym: 'AP', slug: 'autopilot', aliases: ['relax2'] },
  { acronym: 'AT', slug: 'autoplay', aliases: ['auto'] },
  { acronym: 'BR', slug: 'barrel-roll' },
  { acronym: 'BL', slug: 'blinds' },
  { acronym: 'BM', slug: 'bloom' },
  { acronym: 'BU', slug: 'bubbles' },
  { acronym: 'CN', slug: 'cinema' },
  { acronym: 'CL', slug: 'classic' },
  { acronym: 'CS', slug: 'constant-speed' },
  { acronym: 'CO', slug: 'cover' },
  { acronym: 'DC', slug: 'daycore' },
  { acronym: 'DF', slug: 'deflate' },
  { acronym: 'DP', slug: 'depth' },
  { acronym: 'DA', slug: 'difficulty-adjust' },
  { acronym: 'DT', slug: 'double-time' },
  { acronym: 'DS', slug: 'dual-stages' },
  { acronym: 'EZ', slug: 'easy' },
  { acronym: '8K', slug: 'eight-keys', aliases: ['key8'] },
  { acronym: 'FI', slug: 'fade-in' },
  { acronym: '5K', slug: 'five-keys', aliases: ['key5'] },
  { acronym: 'FL', slug: 'flashlight' },
  { acronym: 'FF', slug: 'floating-fruits' },
  { acronym: '4K', slug: 'four-keys', aliases: ['key4'] },
  { acronym: 'FR', slug: 'freeze-frame' },
  { acronym: 'GR', slug: 'grow' },
  { acronym: 'HT', slug: 'half-time' },
  { acronym: 'HR', slug: 'hard-rock' },
  { acronym: 'HD', slug: 'hidden' },
  { acronym: 'HO', slug: 'hold-off' },
  { acronym: 'IN', slug: 'invert' },
  { acronym: 'MG', slug: 'magnetised' },
  { acronym: 'MR', slug: 'mirror' },
  { acronym: 'MF', slug: 'moving-fast' },
  { acronym: 'MU', slug: 'muted' },
  { acronym: 'NC', slug: 'nightcore' },
  { acronym: '9K', slug: 'nine-keys', aliases: ['key9'] },
  { acronym: 'NF', slug: 'no-fail' },
  { acronym: 'NR', slug: 'no-release' },
  { acronym: 'NS', slug: 'no-scope' },
  { acronym: '1K', slug: 'one-key', aliases: ['key1'] },
  { acronym: 'PF', slug: 'perfect' },
  { acronym: 'RD', slug: 'random' },
  { acronym: 'RX', slug: 'relax' },
  { acronym: 'RP', slug: 'repel' },
  { acronym: '7K', slug: 'seven-keys', aliases: ['key7'] },
  { acronym: 'SR', slug: 'simplified-rhythm' },
  { acronym: 'SG', slug: 'single-tap' },
  { acronym: '6K', slug: 'six-keys', aliases: ['key6'] },
  { acronym: 'SI', slug: 'spin-in' },
  { acronym: 'SO', slug: 'spun-out' },
  { acronym: 'ST', slug: 'strict-tracking' },
  { acronym: 'SD', slug: 'sudden-death' },
  { acronym: 'SW', slug: 'swap' },
  { acronym: 'SY', slug: 'synesthesia' },
  { acronym: 'TP', slug: 'target-practice' },
  { acronym: '10K', slug: 'ten-keys', aliases: ['key10'] },
  { acronym: '3K', slug: 'three-keys', aliases: ['key3'] },
  { acronym: 'TD', slug: 'touch-device' },
  { acronym: 'TC', slug: 'traceable' },
  { acronym: 'TR', slug: 'transform' },
  { acronym: 'V2', slug: 'v2', aliases: ['scorev2'] },
  { acronym: 'WG', slug: 'wiggle' },
  { acronym: 'WD', slug: 'wind-down' },
  { acronym: 'WU', slug: 'wind-up' },
];

function normalizeModKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

const MOD_LOOKUP = new Map<string, { acronym: string; iconUrl: string }>();

for (const entry of MOD_ENTRIES) {
  const iconUrl = MOD_ICONS_BY_SLUG[entry.slug];
  if (!iconUrl) continue;
  const resolved = { acronym: entry.acronym, iconUrl };
  MOD_LOOKUP.set(normalizeModKey(entry.acronym), resolved);
  MOD_LOOKUP.set(normalizeModKey(entry.slug), resolved);
  for (const alias of entry.aliases ?? []) {
    MOD_LOOKUP.set(normalizeModKey(alias), resolved);
  }
}

export interface ResolvedMod {
  label: string;
  iconUrl: string | null;
}

export function resolveModIcon(raw: string): ResolvedMod {
  const trimmed = raw.trim();
  const hit = MOD_LOOKUP.get(normalizeModKey(trimmed));
  if (hit) {
    return { label: hit.acronym, iconUrl: hit.iconUrl };
  }
  return { label: trimmed, iconUrl: null };
}
