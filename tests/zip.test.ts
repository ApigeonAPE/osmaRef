import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { buildZip } from '../apps/desktop/src/main/zip';

describe('buildZip', () => {
  it('builds a valid ZIP archive with local headers and central directory', async () => {
    const zip = await buildZip([
      { name: 'runtime.log', data: 'hello world\n'.repeat(20) },
      { name: 'lobbies\\match-1.log', data: 'short' },
    ]);

    // Local file header signature PK\x03\x04
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    // End of central directory signature PK\x05\x06 at the end (no comment)
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(zip.readUInt16LE(zip.length - 12)).toBe(2); // total entries

    // Forward-slash normalized name in archive
    expect(zip.includes(Buffer.from('lobbies/match-1.log', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('runtime.log', 'utf8'))).toBe(true);

    // First entry is deflated; verify we can inflate its payload
    const nameLen = zip.readUInt16LE(26);
    const compSize = zip.readUInt32LE(18);
    const method = zip.readUInt16LE(8);
    expect(method).toBe(8);
    const payloadStart = 30 + nameLen;
    const inflated = inflateRawSync(zip.subarray(payloadStart, payloadStart + compSize));
    expect(inflated.toString('utf8')).toBe('hello world\n'.repeat(20));
  });

  it('deduplicates colliding archive entry names', async () => {
    const zip = await buildZip([
      { name: 'lobbies/match.log', data: 'first' },
      { name: 'lobbies/match.log', data: 'second' },
    ]);

    expect(zip.readUInt16LE(zip.length - 12)).toBe(2);
    expect(zip.includes(Buffer.from('lobbies/match.log', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('lobbies/match-2.log', 'utf8'))).toBe(true);
  });
});
