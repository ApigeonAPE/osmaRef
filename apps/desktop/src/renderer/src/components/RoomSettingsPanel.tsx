import { useEffect, useMemo, useState } from 'react';
import {
  PLATFORM_TEAM_MODES,
  type MatchType,
  type RoomSnapshot,
  type RoomWinCondition,
  type TransportKind,
} from '@osmaref/contracts';
import {
  diffRoomSettingsPatch,
  roomSettingsFromSnapshot,
  slotSizeOptions,
  type RoomSettingsPatchInput,
  type RoomSettingsState,
} from '@osmaref/domain';
import { useI18n } from '../i18n';
import { Field } from '../ui';

const STABLE_WIN_CONDITIONS: readonly RoomWinCondition[] = [
  'score',
  'accuracy',
  'combo',
  'score_v2',
];

function stableTeamModeLabel(mode: MatchType): string {
  switch (mode) {
    case 'head_to_head':
      return 'Head to Head';
    case 'tag_coop':
      return 'Tag Coop';
    case 'team_versus':
      return 'Team VS';
    case 'tag_team_versus':
      return 'Tag Team VS';
  }
}

function stableWinConditionLabel(condition: RoomWinCondition): string {
  switch (condition) {
    case 'score':
      return 'Score';
    case 'accuracy':
      return 'Accuracy';
    case 'combo':
      return 'Combo';
    case 'score_v2':
      return 'Score V2';
  }
}

export function RoomSettingsPanel({
  transport,
  room,
  disabled,
  onApply,
}: {
  transport: TransportKind;
  room: RoomSnapshot | null;
  disabled: boolean;
  onApply: (patch: RoomSettingsPatchInput) => Promise<void>;
}) {
  const { t } = useI18n();
  const isLazer = transport === 'referee_hub';

  const current = useMemo(
    () => (room ? roomSettingsFromSnapshot(room, transport) : null),
    [room?.matchType, room?.winCondition, room?.maxParticipants, transport],
  );

  const [draft, setDraft] = useState<RoomSettingsState | null>(null);

  const currentTeamMode = current?.teamMode ?? null;
  const currentWinCondition = current?.winCondition ?? null;
  const currentMaxParticipants = current?.maxParticipants ?? null;

  useEffect(() => {
    setDraft(null);
  }, [transport, currentTeamMode, currentWinCondition, currentMaxParticipants]);

  if (!room || !current) {
    return <p className="muted small">{t('Waiting for the first snapshot from the platform.')}</p>;
  }

  const value = draft ?? current;
  const pendingPatch = diffRoomSettingsPatch(current, value, transport);
  const sizes = slotSizeOptions(transport);

  const updateDraft = (patch: Partial<RoomSettingsState>) => {
    setDraft((previous) => ({ ...(previous ?? current), ...patch }));
  };

  return (
    <form
      className="room-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !pendingPatch) return;
        void onApply(pendingPatch);
      }}
    >
      {isLazer ? (
        <Field label={t('Game Type')}>
          <select
            value={value.teamMode}
            disabled={disabled}
            onChange={(event) => updateDraft({ teamMode: event.target.value as MatchType })}
          >
            <option value="head_to_head">{t('Head-to-head')}</option>
            <option value="team_versus">{t('Team VS')}</option>
          </select>
        </Field>
      ) : (
        <>
          <Field label={t('Team Mode')}>
            <select
              value={value.teamMode}
              disabled={disabled}
              onChange={(event) => updateDraft({ teamMode: event.target.value as MatchType })}
            >
              {PLATFORM_TEAM_MODES.stable.map((mode) => (
                <option key={mode} value={mode}>
                  {stableTeamModeLabel(mode)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('Win Condition')}>
            <select
              value={value.winCondition}
              disabled={disabled}
              onChange={(event) =>
                updateDraft({ winCondition: event.target.value as RoomWinCondition })
              }
            >
              {STABLE_WIN_CONDITIONS.map((condition) => (
                <option key={condition} value={condition}>
                  {stableWinConditionLabel(condition)}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}

      <Field label={t('Slot Size')}>
        <select
          value={value.maxParticipants}
          disabled={disabled}
          onChange={(event) => updateDraft({ maxParticipants: Number(event.target.value) })}
        >
          {sizes.map((size) => (
            <option key={size} value={size}>
              {size === 0 ? t('Unlimited') : size}
            </option>
          ))}
        </select>
      </Field>

      <div className="room-settings-actions">
        <button type="submit" className="primary" disabled={disabled || pendingPatch === null}>
          {t('Apply')}
        </button>
      </div>
    </form>
  );
}
