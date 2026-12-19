import type { ChatMessage, HubTeam, RoomPlayer, TransportKind } from '@osmaref/contracts';

/**
 * Normalizes a username for chat team lookup.
 *
 * Keeps leading/trailing spaces intact because IRC nicks with trailing
 * underscores (for example `Vain_`) are converted to trailing spaces by
 * `displayNameFromNick` (`Vain `); replacing spaces with underscores restores
 * exact equivalence with the roster username.
 */
export function normalizeChatUsername(value: string, transport: TransportKind): string {
  const lower = value.toLowerCase();
  return transport === 'irc' ? lower.replace(/ /g, '_') : lower;
}

/**
 * Builds a lookup from chat message author to the player's current room team.
 * Positive `userId` matches take precedence without falling back to username;
 * otherwise matches by normalized username (covering IRC messages without
 * `userId` and outgoing messages before `!mp settings` populates room IDs).
 */
export function buildChatTeamResolver(
  players: readonly RoomPlayer[],
  transport: TransportKind,
): (message: Pick<ChatMessage, 'userId' | 'username' | 'system'>) => HubTeam | null {
  if (players.length === 0) return () => null;

  const byUserId = new Map<number, HubTeam | null>();
  const byUsername = new Map<string, HubTeam | null>();

  for (const player of players) {
    if (player.userId > 0) {
      byUserId.set(player.userId, player.team);
    }
    if (player.username) {
      byUsername.set(normalizeChatUsername(player.username, transport), player.team);
    }
  }

  return (message) => {
    if (message.system || !message.username || message.username === 'BanchoBot') {
      return null;
    }
    if (message.userId !== null && message.userId > 0 && byUserId.has(message.userId)) {
      return byUserId.get(message.userId) ?? null;
    }
    return byUsername.get(normalizeChatUsername(message.username, transport)) ?? null;
  };
}
