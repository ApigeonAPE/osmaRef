import type { HubTeam, MatchType } from '@osmaref/contracts';

const MAX_ROOM_SLOTS = 16;

const BANCHO_SLOT_PREFIX =
  /^Slot (\d+)\s+(Ready|Not Ready|No Map)\s+https?:\/\/osu\.ppy\.sh\/u\/(\d+)\s+(.+)$/i;
const BANCHO_SLOT_TRAILING_DETAILS = /^(.+)\s+\[([^\]]*)\]([^[]*)$/;

const BANCHO_SLOT_MODS = new Set([
  'nofail',
  'easy',
  'touchdevice',
  'hidden',
  'hardrock',
  'suddendeath',
  'doubletime',
  'relax',
  'halftime',
  'nightcore',
  'flashlight',
  'autoplay',
  'spunout',
  'relax2',
  'autopilot',
  'perfect',
  'key1',
  'key2',
  'key3',
  'key4',
  'key5',
  'key6',
  'key7',
  'key8',
  'key9',
  'keymod',
  'keycoop',
  'fadein',
  'random',
  'cinema',
  'target',
  'scorev2',
  'mirror',
  'novideo',
  'freemod',
  'none',
]);

export interface SlotCheckMember {
  userId: number;
  username: string;
}

export interface SlotCheckPlayer {
  userId: number;
  username?: string;
  slot: number | null;
  team: HubTeam | null;
}

export interface ParsedBanchoSlotLine {
  userId: number;
  username: string;
  slot: number;
  team: HubTeam | null;
  mods: string[];
  ready: boolean;
}

export interface SlotCheckContext {
  matchKind: 'lobby' | 'match';
  isQuickRoom: boolean;
  teamSize: number;
  matchType: MatchType;
  redMembers: readonly SlotCheckMember[];
  blueMembers: readonly SlotCheckMember[];
}

export type SlotCheckResult =
  | { kind: 'ok' }
  | { kind: 'not_in_match' }
  | { kind: 'wrong_slot'; expectedSide: HubTeam; expectedSlots: number[] }
  | { kind: 'wrong_team'; expectedSide: HubTeam; actualTeam: HubTeam }
  | {
      kind: 'wrong_slot_and_team';
      expectedSide: HubTeam;
      expectedSlots: number[];
      actualTeam: HubTeam;
    };

/** Returns true when the room is a configured two-team match with at least one listed member. */
export function isSlotCheckEnabled(context: SlotCheckContext): boolean {
  return (
    context.matchKind === 'match' &&
    !context.isQuickRoom &&
    context.teamSize >= 1 &&
    (context.redMembers.length > 0 || context.blueMembers.length > 0)
  );
}

/** Zero-based room slots reserved for the given side under `teamSize`. */
export function expectedSlotsForSide(side: HubTeam, teamSize: number): number[] {
  const size = Math.floor(teamSize);
  if (size < 1) return [];
  const start = side === 'red' ? 0 : size;
  const end = Math.min(MAX_ROOM_SLOTS, side === 'red' ? size : size * 2);
  const slots: number[] = [];
  for (let slot = start; slot < end; slot += 1) {
    slots.push(slot);
  }
  return slots;
}

/** Formats zero-based slot indexes into a 1-based display string. */
export function formatExpectedSlots(expectedSlots: readonly number[]): string {
  if (expectedSlots.length === 0) return '';
  if (expectedSlots.length === 1) return String(expectedSlots[0]! + 1);
  let contiguous = true;
  for (let index = 1; index < expectedSlots.length; index += 1) {
    if (expectedSlots[index]! !== expectedSlots[index - 1]! + 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous) {
    return `${expectedSlots[0]! + 1}–${expectedSlots[expectedSlots.length - 1]! + 1}`;
  }
  return expectedSlots.map((slot) => slot + 1).join(', ');
}

/**
 * Resolves which match side a room player belongs to.
 * Matches by `userId` when positive; otherwise falls back to exact `===` username matching.
 */
export function resolveMemberSide(
  player: Pick<SlotCheckPlayer, 'userId' | 'username'>,
  context: Pick<SlotCheckContext, 'redMembers' | 'blueMembers'>,
): HubTeam | null {
  if (player.userId > 0) {
    if (context.redMembers.some((member) => member.userId === player.userId)) return 'red';
    if (context.blueMembers.some((member) => member.userId === player.userId)) return 'blue';
    return null;
  }
  const username = player.username;
  if (!username) return null;
  if (context.redMembers.some((member) => member.username !== '' && member.username === username)) {
    return 'red';
  }
  if (context.blueMembers.some((member) => member.username !== '' && member.username === username)) {
    return 'blue';
  }
  return null;
}

/** Checks whether a player is in the match roster, in an expected slot, and on the right team color. */
export function checkPlayerSlot(
  player: SlotCheckPlayer,
  context: SlotCheckContext,
): SlotCheckResult {
  if (!isSlotCheckEnabled(context)) return { kind: 'ok' };

  const side = resolveMemberSide(player, context);
  if (side === null) return { kind: 'not_in_match' };

  const expectedSlots = expectedSlotsForSide(side, context.teamSize);
  const slotWrong = player.slot !== null && !expectedSlots.includes(player.slot);

  const teamModeActive =
    context.matchType === 'team_versus' || context.matchType === 'tag_team_versus';
  const teamWrong = teamModeActive && player.team !== null && player.team !== side;

  if (slotWrong && teamWrong) {
    return {
      kind: 'wrong_slot_and_team',
      expectedSide: side,
      expectedSlots,
      actualTeam: player.team!,
    };
  }
  if (slotWrong) {
    return {
      kind: 'wrong_slot',
      expectedSide: side,
      expectedSlots,
    };
  }
  if (teamWrong) {
    return {
      kind: 'wrong_team',
      expectedSide: side,
      actualTeam: player.team!,
    };
  }
  return { kind: 'ok' };
}

function isBanchoSlotDetails(inner: string): boolean {
  const parts = inner
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    if (/^host$/i.test(part) || /^team\s+(red|blue)$/i.test(part)) return true;
    const mods = part
      .split(',')
      .map((mod) => mod.trim().toLowerCase())
      .filter(Boolean);
    return mods.length > 0 && mods.every((mod) => BANCHO_SLOT_MODS.has(mod));
  });
}

/** Parses one BanchoBot `!mp settings` slot line into a structured roster entry, or null otherwise. */
export function parseBanchoSlotLine(text: string): ParsedBanchoSlotLine | null {
  const match = BANCHO_SLOT_PREFIX.exec(text.trim());
  if (!match) return null;
  const rest = match[4]!.trim();
  const trailing = BANCHO_SLOT_TRAILING_DETAILS.exec(rest);

  let username = rest;
  let team: HubTeam | null = null;
  let mods: string[] = [];

  if (trailing && isBanchoSlotDetails(trailing[2]!)) {
    username = trailing[1]!.trim();
    const details = trailing[2]!
      .split('/')
      .map((part) => part.trim())
      .filter(Boolean);
    const teamPart = details.find((part) => /^team\s+(red|blue)$/i.test(part));
    team = teamPart ? (/blue$/i.test(teamPart) ? 'blue' : 'red') : null;
    mods = details
      .filter((part) => !/^host$/i.test(part) && part !== teamPart)
      .join(',')
      .split(',')
      .map((mod) => mod.trim())
      .filter(Boolean);
  }

  return {
    userId: Number(match[3]),
    username,
    // Bancho reports slots as 1-based; the room snapshot uses array indexes.
    slot: Number(match[1]) - 1,
    team,
    mods,
    ready: match[2]!.toLowerCase() === 'ready',
  };
}

/** Checks a BanchoBot message line; returns null if the line is not a `Slot N ...` announcement. */
export function checkBanchoSlotMessage(
  text: string,
  context: SlotCheckContext,
): SlotCheckResult | null {
  const player = parseBanchoSlotLine(text);
  if (!player) return null;
  return checkPlayerSlot(player, context);
}
