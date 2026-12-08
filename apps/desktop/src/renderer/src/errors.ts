/**
 * Normalises anything thrown into the message the UI can display.
 *
 * `ipcRenderer.invoke` wraps a rejected handler as
 * `Error invoking remote method '<channel>': Error: <message>`. The preload
 * bridge strips that wrapper, and it is stripped again here so a renderer-only
 * build or a cached preload cannot leak it into a toast.
 */
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;

export function errorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.replace(IPC_ERROR_PREFIX, '');
}
