import { describe, expect, it } from 'vitest';
import {
  checkBanchoSlotMessage,
  checkPlayerSlot,
  expectedSlotsForSide,
  formatExpectedSlots,
  isSlotCheckEnabled,
  parseBanchoSlotLine,
  resolveMemberSide,
  type SlotCheckContext,
} from '@osmaref/domain';

const baseContext: SlotCheckContext = {
  matchKind: 'match',
  isQuickRoom: false,
  teamSize: 4,
  matchType: 'team_versus',
  redMembers: [
    { userId: 101, username: 'Red Player' },
    { userId: 102, username: 'Red_Two' },
  ],
  blueMembers: [
    { userId: 201, username: 'Blue Player' },
    { userId: 202, username: 'Blue_Two' },
  ],
};

describe('slot check helpers', () => {
  it('computes zero-based expected slot ranges and formats them as 1-based', () => {
    expect(expectedSlotsForSide('red', 1)).toEqual([0]);
    expect(expectedSlotsForSide('blue', 1)).toEqual([1]);
    expect(expectedSlotsForSide('red', 4)).toEqual([0, 1, 2, 3]);
    expect(expectedSlotsForSide('blue', 4)).toEqual([4, 5, 6, 7]);
    expect(expectedSlotsForSide('blue', 10)).toEqual([10, 11, 12, 13, 14, 15]);

    expect(formatExpectedSlots([])).toBe('');
    expect(formatExpectedSlots([0])).toBe('1');
    expect(formatExpectedSlots([0, 1, 2, 3])).toBe('1–4');
    expect(formatExpectedSlots([4, 5, 6, 7])).toBe('5–8');
    expect(formatExpectedSlots([0, 2, 4])).toBe('1, 3, 5');
  });

  it('disables checks for lobbies, quick rooms, or empty rosters', () => {
    expect(isSlotCheckEnabled(baseContext)).toBe(true);
    expect(isSlotCheckEnabled({ ...baseContext, matchKind: 'lobby' })).toBe(false);
    expect(isSlotCheckEnabled({ ...baseContext, isQuickRoom: true })).toBe(false);
    expect(isSlotCheckEnabled({ ...baseContext, redMembers: [], blueMembers: [] })).toBe(false);

    expect(
      checkPlayerSlot(
        { userId: 999, username: 'Stranger', slot: 10, team: 'blue' },
        { ...baseContext, matchKind: 'lobby' },
      ),
    ).toEqual({ kind: 'ok' });
  });
});

describe('member identity resolution', () => {
  it('matches positive userId even if username changed, without falling back by name', () => {
    expect(
      resolveMemberSide({ userId: 101, username: 'RenamedPlayer' }, baseContext),
    ).toBe('red');
    expect(
      resolveMemberSide({ userId: 9999, username: 'Red Player' }, baseContext),
    ).toBeNull();
  });

  it('requires exact character equality when falling back to username (userId === 0)', () => {
    expect(resolveMemberSide({ userId: 0, username: 'Red Player' }, baseContext)).toBe('red');
    expect(resolveMemberSide({ userId: 0, username: 'Red_Two' }, baseContext)).toBe('red');
    expect(resolveMemberSide({ userId: 0, username: 'Blue Player' }, baseContext)).toBe('blue');

    expect(resolveMemberSide({ userId: 0, username: 'red player' }, baseContext)).toBeNull();
    expect(resolveMemberSide({ userId: 0, username: 'Red_Player' }, baseContext)).toBeNull();
    expect(resolveMemberSide({ userId: 0, username: 'Red Two' }, baseContext)).toBeNull();
    expect(resolveMemberSide({ userId: 0, username: ' Red Player ' }, baseContext)).toBeNull();
    expect(resolveMemberSide({ userId: 0, username: '' }, baseContext)).toBeNull();
  });
});

describe('checkPlayerSlot', () => {
  it('validates 1v1 and team matches', () => {
    const soloContext: SlotCheckContext = {
      ...baseContext,
      teamSize: 1,
      redMembers: [{ userId: 101, username: 'Red One' }],
      blueMembers: [{ userId: 201, username: 'Blue One' }],
    };

    expect(checkPlayerSlot({ userId: 101, slot: 0, team: 'red' }, soloContext)).toEqual({
      kind: 'ok',
    });
    expect(checkPlayerSlot({ userId: 201, slot: 1, team: 'blue' }, soloContext)).toEqual({
      kind: 'ok',
    });
    expect(checkPlayerSlot({ userId: 101, slot: 1, team: 'red' }, soloContext)).toEqual({
      kind: 'wrong_slot',
      expectedSide: 'red',
      expectedSlots: [0],
    });
  });

  it('detects not_in_match, wrong_slot, wrong_team, and wrong_slot_and_team', () => {
    expect(
      checkPlayerSlot({ userId: 777, username: 'Spectator', slot: 0, team: 'red' }, baseContext),
    ).toEqual({ kind: 'not_in_match' });

    expect(
      checkPlayerSlot({ userId: 101, slot: 4, team: 'red' }, baseContext),
    ).toEqual({
      kind: 'wrong_slot',
      expectedSide: 'red',
      expectedSlots: [0, 1, 2, 3],
    });

    expect(
      checkPlayerSlot({ userId: 101, slot: 1, team: 'blue' }, baseContext),
    ).toEqual({
      kind: 'wrong_team',
      expectedSide: 'red',
      actualTeam: 'blue',
    });

    expect(
      checkPlayerSlot({ userId: 201, slot: 0, team: 'red' }, baseContext),
    ).toEqual({
      kind: 'wrong_slot_and_team',
      expectedSide: 'blue',
      expectedSlots: [4, 5, 6, 7],
      actualTeam: 'red',
    });
  });

  it('ignores team color in head_to_head and ignores missing slot when checking team', () => {
    expect(
      checkPlayerSlot(
        { userId: 101, slot: 0, team: 'blue' },
        { ...baseContext, matchType: 'head_to_head' },
      ),
    ).toEqual({ kind: 'ok' });

    expect(
      checkPlayerSlot(
        { userId: 101, slot: 1, team: 'blue' },
        { ...baseContext, matchType: 'tag_team_versus' },
      ),
    ).toEqual({
      kind: 'wrong_team',
      expectedSide: 'red',
      actualTeam: 'blue',
    });

    expect(
      checkPlayerSlot({ userId: 101, slot: null, team: 'red' }, baseContext),
    ).toEqual({ kind: 'ok' });

    expect(
      checkPlayerSlot({ userId: 101, slot: null, team: 'blue' }, baseContext),
    ).toEqual({
      kind: 'wrong_team',
      expectedSide: 'red',
      actualTeam: 'blue',
    });
  });
});

describe('BanchoBot slot line detection', () => {
  it('parses BanchoBot slot lines with host, team, mods, No Map, brackets in username, or head-to-head format', () => {
    expect(
      parseBanchoSlotLine(
        'Slot 2  Ready     https://osu.ppy.sh/u/101 Red Player  [Host / Team Red / NoFail]',
      ),
    ).toEqual({
      userId: 101,
      username: 'Red Player',
      slot: 1,
      team: 'red',
      mods: ['NoFail'],
      ready: true,
    });

    expect(
      parseBanchoSlotLine('Slot 5  Ready     https://osu.ppy.sh/u/201 Blue Player'),
    ).toEqual({
      userId: 201,
      username: 'Blue Player',
      slot: 4,
      team: null,
      mods: [],
      ready: true,
    });

    expect(
      parseBanchoSlotLine('Slot 3  No Map    https://osu.ppy.sh/u/102 Red_Two  [Team Red / Hidden]'),
    ).toEqual({
      userId: 102,
      username: 'Red_Two',
      slot: 2,
      team: 'red',
      mods: ['Hidden'],
      ready: false,
    });

    expect(
      parseBanchoSlotLine('Slot 1  Ready     https://osu.ppy.sh/u/895581 [-GN]  [Host / Team Red / NoFail]'),
    ).toEqual({
      userId: 895581,
      username: '[-GN]',
      slot: 0,
      team: 'red',
      mods: ['NoFail'],
      ready: true,
    });

    expect(
      parseBanchoSlotLine('Slot 4  Not Ready https://osu.ppy.sh/u/12345 [Crz]Player  [Team Blue]'),
    ).toEqual({
      userId: 12345,
      username: '[Crz]Player',
      slot: 3,
      team: 'blue',
      mods: [],
      ready: false,
    });

    expect(
      parseBanchoSlotLine(
        'Slot 6  Not Ready https://osu.ppy.sh/u/895581 [-GN] [Team Red ]Incorrect slot, player should be in slot 1, 2 or 3',
      ),
    ).toEqual({
      userId: 895581,
      username: '[-GN]',
      slot: 5,
      team: 'red',
      mods: [],
      ready: false,
    });

    expect(
      parseBanchoSlotLine('Slot 2  No Map    https://osu.ppy.sh/u/895581 [-GN]'),
    ).toEqual({
      userId: 895581,
      username: '[-GN]',
      slot: 1,
      team: null,
      mods: [],
      ready: false,
    });

    expect(
      parseBanchoSlotLine('Slot 8  Ready     https://osu.ppy.sh/u/54321 Player [VN]'),
    ).toEqual({
      userId: 54321,
      username: 'Player [VN]',
      slot: 7,
      team: null,
      mods: [],
      ready: true,
    });

    expect(
      parseBanchoSlotLine('Slot 8  Ready     https://osu.ppy.sh/u/54321 Player [VN]  [Host / NoFail]'),
    ).toEqual({
      userId: 54321,
      username: 'Player [VN]',
      slot: 7,
      team: null,
      mods: ['NoFail'],
      ready: true,
    });

    expect(parseBanchoSlotLine('All players are ready')).toBeNull();
  });

  it('evaluates BanchoBot slot lines against match context', () => {
    expect(
      checkBanchoSlotMessage(
        'Slot 1  Ready     https://osu.ppy.sh/u/101 Red Player  [Team Red]',
        baseContext,
      ),
    ).toEqual({ kind: 'ok' });

    expect(
      checkBanchoSlotMessage(
        'Slot 7  Not Ready https://osu.ppy.sh/u/101 Red Player  [Team Blue / NoFail]',
        baseContext,
      ),
    ).toEqual({
      kind: 'wrong_slot_and_team',
      expectedSide: 'red',
      expectedSlots: [0, 1, 2, 3],
      actualTeam: 'blue',
    });

    expect(
      checkBanchoSlotMessage(
        'Slot 5  No Map    https://osu.ppy.sh/u/101 [-GN]  [Team Red]',
        baseContext,
      ),
    ).toEqual({
      kind: 'wrong_slot',
      expectedSide: 'red',
      expectedSlots: [0, 1, 2, 3],
    });

    expect(
      checkBanchoSlotMessage(
        'Slot 3  Not Ready https://osu.ppy.sh/u/999 Outsider [Team Red]',
        baseContext,
      ),
    ).toEqual({ kind: 'not_in_match' });

    expect(checkBanchoSlotMessage('Match starts in 10 seconds', baseContext)).toBeNull();
  });
});
