import {
  isTeamModeAllowed,
  type MatchType,
  type RoomSnapshot,
  type RoomWinCondition,
  type TransportKind,
} from '@osmaref/contracts';

export interface RoomSettingsState {
  teamMode: MatchType;
  winCondition: RoomWinCondition;
  maxParticipants: number;
}

export interface RoomSettingsPatchInput {
  teamMode?: MatchType;
  winCondition?: RoomWinCondition;
  maxParticipants?: number;
}

const STABLE_SLOT_SIZES = Array.from({ length: 16 }, (_, index) => index + 1);
const LAZER_SLOT_SIZES = [0, ...Array.from({ length: 15 }, (_, index) => index + 2)];

/** Parses Bancho's room win condition text into the canonical enum value. */
export function normalizeRoomWinCondition(label: string | null | undefined): RoomWinCondition {
  const normalized = (label ?? '').replace(/\s+/g, '').toLowerCase();
  if (normalized === 'accuracy') return 'accuracy';
  if (normalized === 'combo') return 'combo';
  if (normalized === 'scorev2' || normalized === 'scorev2.0') return 'score_v2';
  return 'score';
}

/** Valid slot sizes for the room settings dropdown on each transport. */
export function slotSizeOptions(transport: TransportKind): readonly number[] {
  return transport === 'referee_hub' ? LAZER_SLOT_SIZES : STABLE_SLOT_SIZES;
}

export function isSlotSizeAllowed(transport: TransportKind, size: number): boolean {
  if (!Number.isInteger(size)) return false;
  if (transport === 'referee_hub') {
    return size === 0 || (size >= 2 && size <= 16);
  }
  return size >= 1 && size <= 16;
}

/** Extracts normalized editable room settings from the latest room snapshot. */
export function roomSettingsFromSnapshot(
  snapshot: RoomSnapshot,
  transport: TransportKind,
): RoomSettingsState {
  const platform = transport === 'referee_hub' ? 'lazer' : 'stable';
  const teamMode: MatchType = isTeamModeAllowed(platform, snapshot.matchType)
    ? snapshot.matchType
    : 'head_to_head';
  const winCondition = normalizeRoomWinCondition(snapshot.winCondition);
  const maxParticipants = isSlotSizeAllowed(transport, snapshot.maxParticipants)
    ? snapshot.maxParticipants
    : transport === 'referee_hub'
      ? 0
      : 16;
  return { teamMode, winCondition, maxParticipants };
}

/** Returns only the fields that differ from the room's current settings, or null when unchanged. */
export function diffRoomSettingsPatch(
  current: RoomSettingsState,
  draft: RoomSettingsState,
  transport: TransportKind,
): RoomSettingsPatchInput | null {
  const patch: RoomSettingsPatchInput = {};
  if (draft.teamMode !== current.teamMode) {
    patch.teamMode = draft.teamMode;
  }
  if (transport === 'irc' && draft.winCondition !== current.winCondition) {
    patch.winCondition = draft.winCondition;
  }
  if (draft.maxParticipants !== current.maxParticipants) {
    patch.maxParticipants = draft.maxParticipants;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
