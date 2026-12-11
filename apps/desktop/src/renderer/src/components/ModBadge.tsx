import { resolveModIcon } from '../mods';

export type ModBadgeVariant = 'plain' | 'required' | 'allowed';

export function ModBadge({
  mod,
  variant = 'plain',
}: {
  mod: string;
  variant?: ModBadgeVariant;
}) {
  const { label, iconUrl } = resolveModIcon(mod);
  if (!iconUrl) {
    const chipClass =
      variant === 'required'
        ? 'mod-chip required'
        : variant === 'allowed'
          ? 'mod-chip allowed'
          : 'mod-chip';
    return <span className={chipClass}>{label}</span>;
  }

  return (
    <span
      className={`mod-badge${variant === 'allowed' ? ' allowed' : ''}${
        variant === 'required' ? ' required' : ''
      }`}
      title={label}
    >
      <span className="mod-icon-frame">
        <img className="mod-icon" src={iconUrl} alt={label} draggable={false} />
      </span>
    </span>
  );
}
