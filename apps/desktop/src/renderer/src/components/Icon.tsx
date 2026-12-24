export type IconSize = 'sm' | 'md' | 'lg' | 'xl';

export function Icon({
  name,
  size = 'sm',
  filled = false,
  className,
}: {
  name: string;
  size?: IconSize;
  filled?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`material-symbols-rounded icon icon-${size}${
        filled ? ' icon-filled' : ''
      }${className ? ` ${className}` : ''}`}
      aria-hidden="true"
    >
      {name}
    </span>
  );
}
