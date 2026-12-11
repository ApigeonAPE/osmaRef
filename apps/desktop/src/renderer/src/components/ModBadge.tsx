import { resolveModIcon } from '../mods';

export type ModBadgeVariant = 'plain' | 'required' | 'allowed';

export function ModBadge({
  mod,
  variant = 'plain',
  showTitle = true,
}: {
  mod: string;
  variant?: ModBadgeVariant;
  showTitle?: boolean;
}) {
  const { label, iconUrl } = resolveModIcon(mod);
  if (!iconUrl) {
    const chipClass =
      variant === 'required'
        ? 'mod-chip required'
        : variant === 'allowed'
          ? 'mod-chip allowed'
          : 'mod-chip';
    return (
      <span className={chipClass} title={showTitle ? label : undefined}>
        {label}
      </span>
    );
  }

  return (
    <span
      className={`mod-badge${variant === 'allowed' ? ' allowed' : ''}${
        variant === 'required' ? ' required' : ''
      }`}
      title={showTitle ? label : undefined}
    >
      <span className="mod-icon-frame">
        <img className="mod-icon" src={iconUrl} alt={label} draggable={false} />
      </span>
    </span>
  );
}

export interface ModStackItem {
  mod: string;
  variant?: ModBadgeVariant;
}

export function formatModStackTitle(items: ModStackItem[]): string {
  return items
    .map(({ mod, variant }) => {
      const { label } = resolveModIcon(mod);
      return variant === 'allowed' ? `[${label}]` : label;
    })
    .join(', ');
}

export function ModStack({ items }: { items: ModStackItem[] }) {
  if (items.length === 0) return null;
  const title = formatModStackTitle(items);
  return (
    <span className="mod-stack" title={title}>
      {items.map((item, index) => (
        <span
          key={`${item.variant ?? 'plain'}-${item.mod}-${index}`}
          className="mod-stack-item"
          style={{ zIndex: items.length - index }}
        >
          <ModBadge mod={item.mod} variant={item.variant} showTitle={false} />
        </span>
      ))}
    </span>
  );
}
