import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

const deflateRawAsync = promisify(deflateRaw);

export interface ZipEntryInput {
  /** Forward-slash relative path inside the archive (e.g. `lobbies/match.log`). */
  name: string;
  data: Uint8Array | string;
}

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const MAX_ZIP32_ENTRIES = 0xffff;
const MAX_ZIP32_UINT32 = 0xffffffff;

/**
 * Builds a standard ZIP archive buffer using Node's built-in `zlib.deflateRaw`
 * and `zlib.crc32` with zero third-party dependencies.
 */
export async function buildZip(entries: ZipEntryInput[]): Promise<Buffer> {
  if (entries.length > MAX_ZIP32_ENTRIES) {
    throw new Error(`ZIP archive exceeds maximum entry count (${MAX_ZIP32_ENTRIES})`);
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const usedNames = new Set<string>();
  let offset = 0;

  const { dosTime, dosDate } = toDosDateTime(new Date());

  for (const entry of entries) {
    const normalizedName = uniqueEntryName(
      entry.name.replace(/\\/g, '/').replace(/^\/+/, '') || 'entry',
      usedNames,
    );
    const nameBuf = Buffer.from(normalizedName, 'utf8');
    const rawBuf =
      typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data);
    if (rawBuf.length > MAX_ZIP32_UINT32) {
      throw new Error(`ZIP entry exceeds 4 GiB limit: ${normalizedName}`);
    }

    const compressed = await deflateRawAsync(rawBuf);
    const useDeflate = compressed.length < rawBuf.length;
    const payload = useDeflate ? compressed : rawBuf;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawBuf) >>> 0;

    if (offset > MAX_ZIP32_UINT32) {
      throw new Error('ZIP archive exceeds 4 GiB limit');
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirOffset = offset;
  const centralDirSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  if (centralDirOffset > MAX_ZIP32_UINT32 || centralDirSize > MAX_ZIP32_UINT32) {
    throw new Error('ZIP archive exceeds 4 GiB limit');
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function uniqueEntryName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const slashIdx = name.lastIndexOf('/');
  const dotIdx = name.lastIndexOf('.');
  const hasExt = dotIdx > slashIdx + 1;
  const base = hasExt ? name.slice(0, dotIdx) : name;
  const ext = hasExt ? name.slice(dotIdx) : '';
  let index = 2;
  let candidate = `${base}-${index}${ext}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${base}-${index}${ext}`;
  }
  used.add(candidate);
  return candidate;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}
