import { KNOWN_MODS, type Platform } from '@osmaref/contracts';
import { useI18n } from '../i18n';
import { MOD_CATEGORY_ORDER, resolveModIcon, type ModCategory } from '../mods';
import { ModBadge } from './ModBadge';

export const SELECTABLE_MODS = KNOWN_MODS.filter(
  (mod) => mod !== 'NM' && mod !== 'FREEMOD' && mod !== 'NONE' && mod !== 'V2',
);

const STABLE_MODS = [
  'EZ',
  'NF',
  'HT',
  'HR',
  'SD',
  'PF',
  'DT',
  'NC',
  'HD',
  'FI',
  'FL',
  'SO',
  'RX',
  'AP',
  'AT',
  'MR',
];

export type ModSelection = {
  required: string[];
  allowed: string[];
  freemod: boolean;
  freestyle: boolean;
};

export function ModSelector({
  required,
  allowed,
  freemod,
  freestyle,
  onChange,
  platform = 'lazer',
  showFreeToggle = true,
}: {
  required: string[];
  allowed: string[];
  freemod: boolean;
  freestyle: boolean;
  onChange: (next: ModSelection) => void;
  platform?: Platform;
  /** Hides the Freemod/Freestyle toggle for callers that only edit mods. */
  showFreeToggle?: boolean;
}) {
  const { t } = useI18n();
  const stable = platform === 'stable';
  const forcedMods = stable ? [...new Set([...required, ...allowed])] : required;
  const optionalMods = stable ? [] : allowed;
  const mods = [...new Set([...(stable ? STABLE_MODS : SELECTABLE_MODS), ...required, ...allowed])];
  const locked = !stable && freestyle;

  const grouped = new Map<ModCategory, string[]>();
  for (const mod of mods) {
    const category = resolveModIcon(mod).category;
    const list = grouped.get(category);
    if (list) list.push(mod);
    else grouped.set(category, [mod]);
  }
  const columns = MOD_CATEGORY_ORDER.map((category) => ({
    category,
    mods: grouped.get(category) ?? [],
  })).filter((column) => column.mods.length > 0);

  const toggleRequired = (mod: string) => {
    if (locked) return;
    const active = forcedMods.includes(mod);
    onChange({
      required: active ? forcedMods.filter((item) => item !== mod) : [...forcedMods, mod],
      allowed: stable ? [] : allowed.filter((item) => item !== mod),
      freemod: stable ? freemod : false,
      freestyle: stable ? false : freestyle,
    });
  };

  const toggleAllowed = (mod: string) => {
    if (locked || stable) return;
    onChange({
      required: required.filter((item) => item !== mod),
      allowed: allowed.includes(mod)
        ? allowed.filter((item) => item !== mod)
        : [...allowed, mod],
      freemod: false,
      freestyle,
    });
  };

  return (
    <div className={`mod-selector${stable ? ' stable' : ''}`}>
      <div className={`mod-selector-summary${locked ? ' disabled' : ''}`}>
        <div className="mod-selector-row">
          <span className="mod-selector-row-label">{t('Required')}</span>
          <div className="mod-selector-row-mods">
            {forcedMods.length > 0 ? (
              forcedMods.map((mod) => (
                <button
                  key={`req-${mod}`}
                  type="button"
                  disabled={locked}
                  className="mod-selector-chip"
                  onClick={() => toggleRequired(mod)}
                >
                  <ModBadge mod={mod} variant="required" />
                </button>
              ))
            ) : (
              <span className="mod-selector-hint">{t('Left-click a mod to add as required')}</span>
            )}
          </div>
        </div>
        {!stable ? (
          <div className="mod-selector-row">
            <span className="mod-selector-row-label">{t('Allowed')}</span>
            <div className="mod-selector-row-mods">
              {optionalMods.length > 0 ? (
                optionalMods.map((mod) => (
                  <button
                    key={`allow-${mod}`}
                    type="button"
                    disabled={locked}
                    className="mod-selector-chip"
                    onClick={() => toggleAllowed(mod)}
                  >
                    <ModBadge mod={mod} variant="allowed" />
                  </button>
                ))
              ) : (
                <span className="mod-selector-hint">
                  {t('Right-click a mod to add as allowed')}
                </span>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {showFreeToggle ? (
        <div className="mod-selector-toggle-bar">
          <button
            type="button"
            className={`freestyle-toggle${(stable ? freemod : freestyle) ? ' active' : ''}`}
            onClick={() =>
              stable
                ? onChange({ required: forcedMods, allowed: [], freemod: !freemod, freestyle: false })
                : onChange({ required: [], allowed: [], freemod: false, freestyle: !freestyle })
            }
          >
            {stable ? 'Freemod' : 'Freestyle'}
          </button>
        </div>
      ) : null}

      <div className={`mod-selector-columns${locked ? ' disabled' : ''}`}>
        {columns.map((column) => (
          <div key={column.category} className="mod-selector-column">
            {column.mods.map((mod) => {
              const forced = forcedMods.includes(mod);
              const optional = !stable && optionalMods.includes(mod);
              return (
                <button
                  key={mod}
                  type="button"
                  disabled={locked}
                  aria-pressed={forced || optional}
                  className={`mod-selector-button${forced ? ' forced' : ''}${
                    optional ? ' allowed' : ''
                  }`}
                  onClick={() => toggleRequired(mod)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    toggleAllowed(mod);
                  }}
                >
                  <ModBadge mod={mod} />
                  <span className="mod-selector-acronym">{mod}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
