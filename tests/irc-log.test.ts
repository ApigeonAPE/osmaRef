import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IrcChannelRecord } from '@osmaref/contracts';
import {
  IrcChannelLog,
  MAX_IRC_LOG_BYTES,
  channelFilePath,
  channelFileStem,
  listChannelLogs,
  readChannelLogAll,
} from '../apps/desktop/src/main/irc-log';

function record(text: string, channel = '#mp_123'): IrcChannelRecord {
  return {
    at: '2026-01-01T00:00:00.000Z',
    channel,
    direction: 'in',
    command: 'PRIVMSG',
    nick: 'Player',
    target: channel,
    text,
    action: false,
    self: false,
  };
}

describe('IRC channel log', () => {
  it('normalizes channel names into safe file stems', () => {
    expect(channelFileStem('#mp_123')).toBe('mp_123');
    expect(channelFileStem('#Osu')).toBe('osu');
    expect(channelFileStem('#osu/中文')).toBe('osu_');
    expect(channelFilePath('logs', '#mp_123')).toBe(join('logs', 'mp_123.ndjson'));
  });

  it('appends one NDJSON line per message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-log-'));
    const log = new IrcChannelLog(join(dir, 'irc'));
    try {
      log.append(record('hello'));
      log.append(record('world'));
      await log.idle();

      const lines = readFileSync(channelFilePath(join(dir, 'irc'), '#mp_123'), 'utf8')
        .trim()
        .split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0]!).text).toBe('hello');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rotates a channel file once it reaches the size limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-log-'));
    const ircDir = join(dir, 'irc');
    const log = new IrcChannelLog(ircDir, undefined, 200);
    try {
      for (let index = 0; index < 20; index += 1) log.append(record(`line ${index}`));
      await log.idle();

      const names = readdirSync(ircDir).sort();
      expect(names).toContain('mp_123.ndjson');
      expect(names).toContain('mp_123.ndjson.1');
      expect(names.every((name) => name.startsWith('mp_123.ndjson'))).toBe(true);
      expect(MAX_IRC_LOG_BYTES).toBe(8 * 1024 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a write failure once and keeps accepting messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-log-'));
    // Occupying the directory path makes mkdir fail.
    const file = join(dir, 'irc');
    writeFileSync(file, 'not a directory');
    const errors: string[] = [];
    const log = new IrcChannelLog(file, (message) => errors.push(message));
    try {
      log.append(record('one'));
      log.append(record('two'));
      await log.idle();
      expect(errors).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists and reads rotated channel logs while rejecting unsafe keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irclog-mgmt-'));
    try {
      const log = new IrcChannelLog(dir, undefined, 160);
      for (let i = 0; i < 6; i += 1) {
        log.append(record(`msg-${i}`, '#mp_999'));
      }
      await log.idle();
      writeFileSync(join(dir, 'bad..key.ndjson'), '{"channel":"#bad"}\n');

      const listed = await listChannelLogs(dir);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.fileKey).toBe('mp_999');
      expect(listed[0]?.channel).toBe('#mp_999');
      expect(listed[0]?.rotatedCount).toBeGreaterThanOrEqual(1);

      const all = await readChannelLogAll(dir, 'mp_999');
      expect(all.records.length).toBe(3);

      await expect(readChannelLogAll(dir, '../secret')).rejects.toThrow(/Invalid IRC log file key/);
      await expect(readChannelLogAll(dir, 'a/b')).rejects.toThrow(/Invalid IRC log file key/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads recent PRIVMSG entries backwards across rotated files and skips NOTICE/bad/colliding lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-tail-'));
    try {
      const log = new IrcChannelLog(dir, undefined, 340);
      for (let i = 0; i < 6; i += 1) {
        log.append({
          ...record(`msg-${i}`, '#mp_777'),
          at: `2026-01-01T00:00:0${i}.000Z`,
        });
      }
      log.append({
        ...record('server notice', '#mp_777'),
        command: 'NOTICE',
        at: '2026-01-01T00:00:09.000Z',
      });
      await log.idle();

      const recent = await log.readRecent('#mp_777', 3);
      expect(recent.map((e) => e.record.text)).toEqual(['msg-3', 'msg-4', 'msg-5']);
      expect(recent[0]?.id).toMatch(/^mp_777\.ndjson(?:\.\d)?:\d+$/);

      // Corrupt line + colliding channel stem should be ignored.
      const file = channelFilePath(dir, '#mp_777');
      writeFileSync(
        file,
        `${readFileSync(file, 'utf8')}{bad json\n${JSON.stringify(record('other', '#mp?777'))}\n`,
        'utf8',
      );
      const after = await log.readRecent('#mp_777', 2);
      expect(after.map((e) => e.record.text)).toEqual(['msg-4', 'msg-5']);

      // Limit 0 and missing channel return empty arrays.
      expect(await log.readRecent('#mp_777', 0)).toEqual([]);
      expect(await log.readRecent('#mp_does_not_exist', 10)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves multi-byte UTF-8 lines across tail chunk boundaries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'osmaref-irc-utf8-'));
    try {
      const log = new IrcChannelLog(dir);
      const longText = `开头${'中'.repeat(30_000)}结尾`;
      log.append(record(longText, '#mp_utf8'));
      log.append(record('你好世界', '#mp_utf8'));
      await log.idle();

      const recent = await log.readRecent('#mp_utf8', 2);
      expect(recent.map((e) => e.record.text)).toEqual([longText, '你好世界']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
