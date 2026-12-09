const DEDUPE_MS = 5_000;
const MAX_TRACKED = 100;

/** Last time each message was sent, so a re-render loop cannot flood the log. */
const recent = new Map<string, number>();

/**
 * Forwards a renderer failure to the main process runtime log.
 *
 * A packaged build has no visible console, so this is the only way a renderer
 * error becomes inspectable after the fact. Reporting must never throw.
 */
export function reportError(message: string, details?: string): void {
  const text = message.trim();
  if (!text) return;
  const now = Date.now();
  const last = recent.get(text);
  if (last !== undefined && now - last < DEDUPE_MS) return;
  if (recent.size >= MAX_TRACKED) {
    for (const [key, at] of recent) {
      if (now - at >= DEDUPE_MS) recent.delete(key);
    }
    if (recent.size >= MAX_TRACKED) recent.clear();
  }
  recent.set(text, now);
  void window.osmaRef.app
    .clientLog({
      level: 'error',
      message: text.slice(0, 2000),
      details: details ? details.slice(0, 8000) : null,
    })
    .catch(() => undefined);
}
