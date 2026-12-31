import { describe, expect, it } from 'vitest';
import {
  RoomSnapshotSchema,
  UpdateRoomSettingsInputSchema,
  type RoomSnapshot,
} from '@osmaref/contracts';
import {
  diffRoomSettingsPatch,
  isSlotSizeAllowed,
  normalizeRoomWinCondition,
  roomSettingsFromSnapshot,
  slotSizeOptions,
} from '@osmaref/domain';

function makeSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return RoomSnapshotSchema.parse({
    roomId: '100',
    name: 'Test Room',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

describe('room settings helpers', () => {
  it('normalizes Bancho win condition labels', () => {
    expect(normalizeRoomWinCondition('Score')).toBe('score');
    expect(normalizeRoomWinCondition('ScoreV2')).toBe('score_v2');
    expect(normalizeRoomWinCondition('Score V2')).toBe('score_v2');
    expect(normalizeRoomWinCondition('Accuracy')).toBe('accuracy');
    expect(normalizeRoomWinCondition('Combo')).toBe('combo');
    expect(normalizeRoomWinCondition(null)).toBe('score');
    expect(normalizeRoomWinCondition(undefined)).toBe('score');
  });

  it('returns transport-specific slot size options and validation', () => {
    expect(slotSizeOptions('irc')).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    expect(slotSizeOptions('referee_hub')).toEqual([
      0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);

    expect(isSlotSizeAllowed('irc', 0)).toBe(false);
    expect(isSlotSizeAllowed('irc', 1)).toBe(true);
    expect(isSlotSizeAllowed('irc', 16)).toBe(true);
    expect(isSlotSizeAllowed('irc', 17)).toBe(false);

    expect(isSlotSizeAllowed('referee_hub', 0)).toBe(true);
    expect(isSlotSizeAllowed('referee_hub', 1)).toBe(false);
    expect(isSlotSizeAllowed('referee_hub', 2)).toBe(true);
    expect(isSlotSizeAllowed('referee_hub', 16)).toBe(true);
  });

  it('extracts normalized settings from snapshots for both transports', () => {
    const stable = roomSettingsFromSnapshot(
      makeSnapshot({
        matchType: 'tag_team_versus',
        winCondition: 'ScoreV2',
        maxParticipants: 8,
      }),
      'irc',
    );
    expect(stable).toEqual({
      teamMode: 'tag_team_versus',
      winCondition: 'score_v2',
      maxParticipants: 8,
    });

    const lazer = roomSettingsFromSnapshot(
      makeSnapshot({
        matchType: 'team_versus',
        winCondition: null,
        maxParticipants: 0,
      }),
      'referee_hub',
    );
    expect(lazer).toEqual({
      teamMode: 'team_versus',
      winCondition: 'score',
      maxParticipants: 0,
    });

    // Unsupported values degrade safely to valid defaults for the transport.
    expect(
      roomSettingsFromSnapshot(
        makeSnapshot({ matchType: 'tag_coop', maxParticipants: 1 }),
        'referee_hub',
      ),
    ).toEqual({
      teamMode: 'head_to_head',
      winCondition: 'score',
      maxParticipants: 0,
    });
    expect(
      roomSettingsFromSnapshot(makeSnapshot({ maxParticipants: 0 }), 'irc').maxParticipants,
    ).toBe(16);
  });

  it('diffs only modified fields and omits winCondition on lazer', () => {
    const current = {
      teamMode: 'team_versus' as const,
      winCondition: 'score_v2' as const,
      maxParticipants: 8,
    };
    expect(diffRoomSettingsPatch(current, { ...current }, 'irc')).toBeNull();
    expect(
      diffRoomSettingsPatch(current, { ...current, maxParticipants: 12 }, 'irc'),
    ).toEqual({ maxParticipants: 12 });
    expect(
      diffRoomSettingsPatch(
        current,
        { teamMode: 'head_to_head', winCondition: 'accuracy', maxParticipants: 8 },
        'irc',
      ),
    ).toEqual({ teamMode: 'head_to_head', winCondition: 'accuracy' });
    expect(
      diffRoomSettingsPatch(
        current,
        { teamMode: 'head_to_head', winCondition: 'accuracy', maxParticipants: 0 },
        'referee_hub',
      ),
    ).toEqual({ teamMode: 'head_to_head', maxParticipants: 0 });
  });

  it('validates UpdateRoomSettingsInputSchema', () => {
    expect(
      UpdateRoomSettingsInputSchema.parse({
        sessionId: 'sess-1',
        teamMode: 'team_versus',
        winCondition: 'score_v2',
        maxParticipants: 8,
      }),
    ).toEqual({
      sessionId: 'sess-1',
      teamMode: 'team_versus',
      winCondition: 'score_v2',
      maxParticipants: 8,
    });

    expect(
      UpdateRoomSettingsInputSchema.safeParse({
        sessionId: 'sess-1',
        maxParticipants: 17,
      }).success,
    ).toBe(false);
  });
});
