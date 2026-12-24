import type { MouseEvent, ReactNode } from 'react';
import type { BeatmapInfo, BeatmapLookupFailure } from '@osmaref/contracts';
import { useI18n } from '../i18n';
import { Icon } from './Icon';
import { ModStack } from './ModBadge';

export interface BeatmapRowAction {
  kind: string;
  teamId: string | null;
}

/**
 * One beatmap row. The workbench pool, the playlist below the room and the
 * random-pick preview all render through this so their rows look identical.
 */
export function BeatmapRow({
  label,
  index,
  beatmapId,
  mode,
  rulesetId,
  requiredMods,
  allowedMods,
  freemod,
  freestyle,
  info,
  failure,
  action,
  protectedBy,
  current = false,
  played = false,
  actionable = false,
  teamOneId,
  teamTwoId,
  title,
  leading,
  trailing,
  onActivate,
  onContextMenu,
}: {
  label?: string;
  index?: number;
  beatmapId: number;
  mode?: string;
  rulesetId?: number | null;
  requiredMods: string[];
  allowedMods: string[];
  freemod?: boolean;
  freestyle?: boolean;
  info?: BeatmapInfo;
  failure?: BeatmapLookupFailure;
  action?: BeatmapRowAction | null;
  protectedBy?: string | null;
  current?: boolean;
  played?: boolean;
  actionable?: boolean;
  teamOneId?: string;
  teamTwoId?: string;
  title?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  onActivate?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  const { t } = useI18n();
  const teamClassFor = (teamId: string | null | undefined) =>
    teamId && teamId === teamOneId
      ? ' team-one'
      : teamId && teamId === teamTwoId
        ? ' team-two'
        : '';
  const teamClass = teamClassFor(action?.teamId);
  const actionClass = action ? ` action-${action.kind}` : '';
  const overlay: { kind: 'ban' | 'protect' | 'pick'; teamId: string | null } | null =
    action?.kind === 'ban'
      ? { kind: 'ban', teamId: action.teamId }
      : protectedBy !== undefined
        ? { kind: 'protect', teamId: protectedBy }
        : action?.kind === 'protect'
          ? { kind: 'protect', teamId: action.teamId }
          : action?.kind === 'pick'
            ? { kind: 'pick', teamId: action.teamId }
            : null;
  const hasMods = requiredMods.length > 0 || allowedMods.length > 0 || freemod || freestyle;

  return (
    <div
      className={`pool-row${teamClass}${actionClass}${current ? ' current' : ''}${
        played ? ' played' : ''
      }${actionable ? ' actionable' : ''}`}
      role={actionable ? 'button' : undefined}
      tabIndex={actionable ? 0 : -1}
      onClick={() => {
        if (actionable) onActivate?.();
      }}
      onKeyDown={(event) => {
        if (actionable && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onActivate?.();
        }
      }}
      onContextMenu={onContextMenu}
      title={title ?? `beatmap ${beatmapId}${failure ? `, ${failure.message}` : ''}`}
    >
      {info?.coverUrl ? (
        <span
          className="pool-cover"
          aria-hidden="true"
          style={{ backgroundImage: `url("${info.coverUrl}")` }}
        />
      ) : null}
      <span className="playlist-slot">
        {leading ?? null}
        {index !== undefined ? <span className="slot-index">{index}</span> : null}
        {label ? <span className="slot-tag">{label}</span> : null}
      </span>
      <div className="playlist-main">
        <div className="beatmap-title slot-preview-title">
          <span className="slot-preview-heading">
            <span className="slot-preview-song">
              {info ? info.title : `Beatmap #${beatmapId}`}
            </span>
            {info?.artist ? (
              <span className="slot-preview-artist">by {info.artist}</span>
            ) : null}
            {!info && failure ? (
              <span className={`beatmap-state${failure.notFound ? ' missing' : ' failed'}`}>
                {failure.notFound ? t('not found') : t('lookup failed')}
              </span>
            ) : null}
          </span>
          {info?.difficultyName ? (
            <>
              <span className="slot-preview-sep" aria-hidden="true">
                |
              </span>
              <span className="slot-preview-diff">[{info.difficultyName}]</span>
            </>
          ) : null}
        </div>
        <div className="beatmap-meta">
          #{beatmapId}{' '}
          {info ? modeLabel(info.mode, rulesetId ?? 0) : (mode ?? rulesetName(rulesetId ?? 0))}
        </div>
      </div>
      <div className="playlist-mods">
        <ModStack
          items={[
            ...requiredMods.map((mod) => ({ mod, variant: 'required' as const })),
            ...allowedMods.map((mod) => ({ mod, variant: 'allowed' as const })),
          ]}
        />
        {freemod ? (
          <span className="mod-chip allowed" title="Freemod">
            FM
          </span>
        ) : null}
        {freestyle ? (
          <span className="mod-chip allowed" title="Freestyle">
            FS
          </span>
        ) : null}
        {hasMods ? null : <span className="mod-chip">NM</span>}
        {trailing ?? null}
      </div>
      {overlay ? (
        <span
          className={`pool-overlay overlay-${overlay.kind}${teamClassFor(overlay.teamId)}`}
          aria-hidden="true"
        >
          {overlay.kind === 'ban' ? (
            <Icon name="block" size="xl" className="pool-overlay-icon" />
          ) : overlay.kind === 'protect' ? (
            <Icon name="shield" size="xl" className="pool-overlay-icon" />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

export function rulesetName(rulesetId: number): string {
  return (
    {
      0: 'osu!',
      1: 'osu!taiko',
      2: 'osu!catch',
      3: 'osu!mania',
    }[rulesetId] ?? `ruleset ${rulesetId}`
  );
}

export function modeLabel(mode: string, fallbackRulesetId: number): string {
  switch (mode.toLowerCase()) {
    case 'osu':
      return 'osu!';
    case 'taiko':
      return 'osu!taiko';
    case 'fruits':
    case 'catch':
      return 'osu!catch';
    case 'mania':
      return 'osu!mania';
    default:
      return rulesetName(fallbackRulesetId);
  }
}
