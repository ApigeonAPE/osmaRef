import { randomUUID } from 'node:crypto';
import {
  shouldLog,
  type DesktopEvent,
  type LogEntry,
  type LogLevel,
  type LogScope,
} from '@osmaref/contracts';
import type { AppStore } from './store';

const MAX_DIAGNOSTICS = 500;
const MAX_DETAILS = 8000;
const TRUNCATION_MARKER = '\n… (truncated)';

/**
 * Long-lived credentials only. `!mp password` and room snapshots are handled by
 * the callers; a generic "password" match would mangle ordinary chat text.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(authorization\s*[:=]\s*)[^\r\n]+/gi, '$1***'],
  [/((?:access|refresh)_token\s*[=:]\s*)[^\s&]+/gi, '$1***'],
  [/^(\s*PASS\s+)\S+.*$/gim, '$1***'],
];

function redactLogText(text: string): string {
  return SECRET_PATTERNS.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    text,
  );
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`;
}

export interface LoggerOptions {
  /** Minimum level that is persisted or broadcast; defaults to `debug`. */
  getLevel?: () => LogLevel;
}

/**
 * Central logging service for the main process.
 *
 * Runtime logs are persisted in the store and survive restarts. Connection
 * diagnostics are deliberately memory-only: they describe the current run and
 * are cleared every time osmaRef starts.
 */
export class AppLogger {
  private readonly diagnostics: LogEntry[] = [];
  private emit: (event: DesktopEvent) => void = () => undefined;
  private readonly getLevel: () => LogLevel;

  constructor(
    private readonly store: AppStore,
    options: LoggerOptions = {},
  ) {
    this.getLevel = options.getLevel ?? (() => 'debug');
  }

  /** Replaces the renderer sink; events emitted before a window exists are dropped. */
  setEmitter(emit: (event: DesktopEvent) => void): void {
    this.emit = emit;
  }

  runtime(level: LogLevel, scope: LogScope, message: string, details?: string): void {
    if (!shouldLog(level, this.getLevel())) return;
    const entry = this.makeEntry(level, scope, message, details);
    try {
      this.store.appendRuntimeLog(entry);
    } catch (error) {
      // Logging must never take the application down; the renderer still gets
      // the entry even if persistence failed.
      console.warn('[osmaRef] could not persist the runtime log entry:', error);
    }
    this.emit({ type: 'log', entry });
  }

  diagnostic(level: LogLevel, scope: LogScope, message: string, details?: string): void {
    if (!shouldLog(level, this.getLevel())) return;
    const entry = this.makeEntry(level, scope, message, details);
    this.diagnostics.push(entry);
    if (this.diagnostics.length > MAX_DIAGNOSTICS) {
      this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
    }
    this.emit({ type: 'connection_log', entry });
  }

  getRuntimeLogs(limit = 200): LogEntry[] {
    try {
      return this.store.listRuntimeLogs(this.normalizeLimit(limit));
    } catch {
      return [];
    }
  }

  getDiagnostics(limit = 200): LogEntry[] {
    return this.diagnostics.slice(-this.normalizeLimit(limit));
  }

  private normalizeLimit(limit: number): number {
    return Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 200;
  }

  private makeEntry(
    level: LogLevel,
    scope: LogScope,
    message: string,
    details?: string,
  ): LogEntry {
    return {
      id: randomUUID(),
      at: new Date().toISOString(),
      level,
      scope,
      message: redactLogText(message.trim() || '(no message)'),
      details: details ? truncate(redactLogText(details), MAX_DETAILS) : null,
    };
  }
}
