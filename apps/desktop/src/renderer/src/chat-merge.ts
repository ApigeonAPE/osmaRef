import type { ChatMessage } from '@osmaref/contracts';

const isHistory = (id: string) => id.startsWith('hist:');
const isLocal = (id: string) => id.startsWith('local:') || id.startsWith('out:');

function normalizeNick(value: string): string {
  return value.replace(/ /g, '_').toLowerCase();
}

function compareByTime(a: ChatMessage, b: ChatMessage): number {
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
  return a.at.localeCompare(b.at);
}

/**
 * Merges history backfill with live session messages:
 * 1. Pairs local/out echoes with non-history server self copies within 30s (1:1).
 * 2. Drops `hist:` backfill copies that match non-system live messages within ±2000ms (1:1),
 *    preserving the live copy's non-`hist:` ID so the history divider stays accurate.
 */
export function mergeChatMessages(
  history: readonly ChatMessage[],
  live: readonly ChatMessage[],
  limit = 200,
): ChatMessage[] {
  const histById = new Map<string, ChatMessage>();
  const nonHistById = new Map<string, ChatMessage>();

  for (const message of history) {
    if (isHistory(message.id)) histById.set(message.id, message);
    else nonHistById.set(message.id, message);
  }
  for (const message of live) {
    if (isHistory(message.id)) histById.set(message.id, message);
    else nonHistById.set(message.id, message);
  }

  const nonHist = [...nonHistById.values()].sort(compareByTime);

  // Pair each server copy with at most one optimistic local echo, so two
  // identical lines sent in a row keep both local copies until echoed.
  // Never treat `hist:` backfill entries as server echoes of a new send.
  const serverSelf = nonHist.filter((message) => message.self && !isLocal(message.id));
  const paired = new Set<string>();
  const used = new Set<string>();
  for (const message of nonHist) {
    if (!isLocal(message.id)) continue;
    const at = Date.parse(message.at);
    const match = serverSelf.find(
      (other) =>
        !used.has(other.id) &&
        other.text === message.text &&
        Math.abs(Date.parse(other.at) - at) < 30_000,
    );
    if (!match) continue;
    used.add(match.id);
    paired.add(message.id);
  }
  const dedupedLive = nonHist.filter((message) => !paired.has(message.id));

  const histMessages = [...histById.values()].sort(compareByTime);
  const droppedHist = new Set<number>();
  for (const message of dedupedLive) {
    if (message.system) continue;
    const msgAt = Date.parse(message.at);
    const msgUser = normalizeNick(message.username);
    const msgAction = Boolean(message.action);
    for (let i = 0; i < histMessages.length; i += 1) {
      if (droppedHist.has(i)) continue;
      const hist = histMessages[i]!;
      if (
        hist.self === message.self &&
        normalizeNick(hist.username) === msgUser &&
        hist.text === message.text &&
        Boolean(hist.action) === msgAction &&
        Math.abs(Date.parse(hist.at) - msgAt) <= 2000
      ) {
        droppedHist.add(i);
        break;
      }
    }
  }

  const remainingHist = histMessages.filter((_, index) => !droppedHist.has(index));
  return [...remainingHist, ...dedupedLive].sort(compareByTime).slice(-limit);
}
