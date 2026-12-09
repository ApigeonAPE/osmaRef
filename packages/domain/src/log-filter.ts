import { LOG_LEVEL_RANK, type LogEntry, type LogLevel } from '@osmaref/contracts';

export interface LogFilter {
  /** Lowest level kept; omitted means every level. */
  minLevel?: LogLevel;
  /** Case-insensitive substring matched against scope, message and details. */
  query?: string;
}

/** Pure filter used by the settings page; keeps the UI free of matching rules. */
export function filterLogEntries(entries: LogEntry[], filter: LogFilter): LogEntry[] {
  const minRank = filter.minLevel ? LOG_LEVEL_RANK[filter.minLevel] : 0;
  const query = (filter.query ?? '').trim().toLowerCase();
  return entries.filter((entry) => {
    if (LOG_LEVEL_RANK[entry.level] < minRank) return false;
    if (!query) return true;
    const haystack = `${entry.scope}\n${entry.message}\n${entry.details ?? ''}`.toLowerCase();
    return haystack.includes(query);
  });
}
