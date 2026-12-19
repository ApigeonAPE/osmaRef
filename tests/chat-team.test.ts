import { describe, expect, it } from 'vitest';
import type { RoomPlayer } from '@osmaref/contracts';
import {
  buildChatTeamResolver,
  normalizeChatUsername,
} from '../apps/desktop/src/renderer/src/chat-team';

function player(overrides: Partial<RoomPlayer> & Pick<RoomPlayer, 'userId'>): RoomPlayer {
  return {
    username: undefined,
    mods: [],
    team: null,
    slot: null,
    status: 'idle',
    ...overrides,
  };
}

describe('normalizeChatUsername', () => {
  it('replaces spaces with underscores and lowercases for IRC without trimming', () => {
    expect(normalizeChatUsername('Miyaguni Akari', 'irc')).toBe('miyaguni_akari');
    expect(normalizeChatUsername('Miyaguni_Akari', 'irc')).toBe('miyaguni_akari');
    expect(normalizeChatUsername('Vain ', 'irc')).toBe('vain_');
    expect(normalizeChatUsername('Vain_', 'irc')).toBe('vain_');
    expect(normalizeChatUsername('A_B C', 'irc')).toBe('a_b_c');
  });

  it('lowercases without converting spaces to underscores for referee_hub', () => {
    expect(normalizeChatUsername('Red Player', 'referee_hub')).toBe('red player');
    expect(normalizeChatUsername('Red_Player', 'referee_hub')).toBe('red_player');
    expect(normalizeChatUsername('Vain ', 'referee_hub')).toBe('vain ');
  });
});

describe('buildChatTeamResolver', () => {
  it('returns null for empty rosters, system messages, BanchoBot, and players without a team', () => {
    const emptyResolver = buildChatTeamResolver([], 'irc');
    expect(emptyResolver({ userId: 1, username: 'Anyone', system: false })).toBeNull();

    const resolver = buildChatTeamResolver(
      [
        player({ userId: 1, username: 'BanchoBot', team: 'red' }),
        player({ userId: 2, username: 'osmaRef', team: 'blue' }),
        player({ userId: 3, username: 'NoTeam', team: null }),
        player({ userId: 4, username: 'RedUser', team: 'red' }),
        player({ userId: 5, username: 'BlueUser', team: 'blue' }),
      ],
      'irc',
    );

    expect(resolver({ userId: 1, username: 'BanchoBot', system: false })).toBeNull();
    expect(resolver({ userId: 2, username: 'osmaRef', system: true })).toBeNull();
    expect(resolver({ userId: null, username: '', system: false })).toBeNull();
    expect(resolver({ userId: 3, username: 'NoTeam', system: false })).toBeNull();
    expect(resolver({ userId: null, username: 'Stranger', system: false })).toBeNull();
    expect(resolver({ userId: null, username: 'RedUser', system: false })).toBe('red');
    expect(resolver({ userId: null, username: 'BlueUser', system: false })).toBe('blue');
  });

  it('matches IRC spaces and underscores equivalently including trailing underscores and mixed forms', () => {
    const resolver = buildChatTeamResolver(
      [
        player({ userId: 101, username: 'Miyaguni Akari', team: 'red' }),
        player({ userId: 102, username: 'Vain_', team: 'blue' }),
        player({ userId: 103, username: 'Red_Two', team: 'red' }),
        player({ userId: 104, username: 'A_B C', team: 'blue' }),
      ],
      'irc',
    );

    expect(resolver({ userId: null, username: 'Miyaguni_Akari', system: false })).toBe('red');
    expect(resolver({ userId: null, username: 'miyaguni akari', system: false })).toBe('red');
    expect(resolver({ userId: null, username: 'Vain ', system: false })).toBe('blue');
    expect(resolver({ userId: null, username: 'Vain_', system: false })).toBe('blue');
    expect(resolver({ userId: null, username: 'Red Two', system: false })).toBe('red');
    expect(resolver({ userId: null, username: 'a b c', system: false })).toBe('blue');
  });

  it('falls back to username when outgoing IRC message has userId but room player has userId 0', () => {
    const resolver = buildChatTeamResolver(
      [player({ userId: 0, username: 'Ref User', team: 'red' })],
      'irc',
    );

    expect(resolver({ userId: 999, username: 'Ref_User', system: false })).toBe('red');
  });

  it('does not fall back to username once userId matches a player with team null', () => {
    const resolver = buildChatTeamResolver(
      [
        player({ userId: 10, username: 'SameName', team: null }),
        player({ userId: 0, username: 'SameName', team: 'blue' }),
      ],
      'irc',
    );

    expect(resolver({ userId: 10, username: 'SameName', system: false })).toBeNull();
  });

  it('matches referee_hub by userId without username and keeps space/underscore distinct', () => {
    const resolver = buildChatTeamResolver(
      [
        player({ userId: 42, username: undefined, team: 'red' }),
        player({ userId: 43, username: 'Blue Player', team: 'blue' }),
      ],
      'referee_hub',
    );

    expect(resolver({ userId: 42, username: 'Renamed', system: false })).toBe('red');
    expect(resolver({ userId: null, username: 'blue player', system: false })).toBe('blue');
    expect(resolver({ userId: null, username: 'Blue_Player', system: false })).toBeNull();
  });

  it('reflects team switches and leaves when rebuilt from updated room players', () => {
    const msg = { userId: null, username: 'Switcher', system: false };

    expect(
      buildChatTeamResolver([player({ userId: 1, username: 'Switcher', team: 'red' })], 'irc')(msg),
    ).toBe('red');
    expect(
      buildChatTeamResolver([player({ userId: 1, username: 'Switcher', team: 'blue' })], 'irc')(msg),
    ).toBe('blue');
    expect(
      buildChatTeamResolver([player({ userId: 1, username: 'Switcher', team: null })], 'irc')(msg),
    ).toBeNull();
    expect(buildChatTeamResolver([], 'irc')(msg)).toBeNull();
  });
});
