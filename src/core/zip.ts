/**
 * Minimal ZIP reader/writer for vault export and import.
 *
 * Written by hand so the app ships without a compression dependency. Uses the
 * browser's native `CompressionStream('deflate-raw')` when available and falls
 * back to stored (uncompressed) entries otherwise, so export always works.
 */

export interface ZipEntry {
  /** Slash-separated path inside the archive. */
  path: string;
  data: Uint8Array;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 as required by the ZIP format. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Fixed DOS timestamp (1980-01-01) keeps archives byte-reproducible. */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/*
 * Little-endian accessors implemented with plain index arithmetic.
 * A `DataView` over `bytes.buffer` throws when the buffer comes from another
 * realm (which happens in jsdom and in some embedded webviews), so the archive
 * is read and written byte by byte instead.
 */
function u16le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function u32le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

/** Feed a byte array into a ReadableStream without relying on Blob.stream(). */
function byteStream(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

/*
 * Collect a stream into one byte array.
 * `ReadableStream.arrayBuffer()` is not implemented everywhere (jsdom has no
 * such method), so the reader API is used instead — it is the one method every
 * implementation provides.
 */
async function drain(stream: ReadableStream<Uint8Array>, maxBytes?: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.length > 0) {
      total += value.length;
      if (maxBytes !== undefined && total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Cancellation may reject in some embedded streams; the limit below is authoritative.
        }
        throw new Error(`ZIP entry uncompressed size exceeds the ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const Ctor = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (!Ctor) return Promise.resolve(data);
  return drain(byteStream(data).pipeThrough(new Ctor('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).catch(() => data);
}

function inflateRaw(data: Uint8Array, maxBytes?: number): Promise<Uint8Array> {
  const Ctor = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
  if (!Ctor) {
    return Promise.reject(new Error('this browser cannot inflate deflated ZIP entries'));
  }
  return drain(byteStream(data).pipeThrough(new Ctor('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>), maxBytes).catch((error: unknown) => {
    const message = (error as Error).message;
    if (message.startsWith('ZIP ')) throw error;
    throw new Error(`failed to inflate ZIP entry: ${(error as Error).message}`);
  });
}

/** Fixed DOS timestamp (1980-01-01) keeps archives byte-reproducible. */
const DOS_TIME = 0;
const DOS_DATE = 33;

export interface ZipOptions {
  /** Deflate entries when `CompressionStream` is available (default true). */
  compress?: boolean;
}

export interface ZipLimits {
  maxArchiveBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxPathLength: number;
  maxPathDepth: number;
  /** Max uncompressed/compressed ratio for larger entries. */
  maxCompressionRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 64 * 1024 * 1024,
  maxEntries: 10_000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxPathLength: 512,
  maxPathDepth: 32,
  maxCompressionRatio: 200,
};

/** Tiny entries can have extreme ratios legitimately; check ratio only for real payloads. */
const RATIO_CHECK_MIN_BYTES = 4096;

/** Build a ZIP archive from a list of entries. */
export async function createZip(entries: readonly ZipEntry[], options: ZipOptions = {}): Promise<Uint8Array> {
  const compress = options.compress ?? true;
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path);
    const isDirectory = entry.path.endsWith('/');
    const raw = isDirectory ? new Uint8Array(0) : entry.data;
    const crc = crc32(raw);

    let method = 0;
    let payload = raw;
    if (compress && !isDirectory && raw.length > 64) {
      const deflated = await deflateRaw(raw);
      if (deflated.length < raw.length) {
        method = 8;
        payload = deflated;
      }
    }

    const local = new Uint8Array(30 + nameBytes.length);
    u32le(local, 0, LOCAL_SIG);
    u16le(local, 4, 20);
    u16le(local, 6, 0x0800); // UTF-8 filenames
    u16le(local, 8, method);
    u16le(local, 10, DOS_TIME);
    u16le(local, 12, DOS_DATE);
    u32le(local, 14, crc);
    u32le(local, 18, payload.length);
    u32le(local, 22, raw.length);
    u16le(local, 26, nameBytes.length);
    u16le(local, 28, 0);
    local.set(nameBytes, 30);

    chunks.push(local, payload);

    const dir = new Uint8Array(46 + nameBytes.length);
    u32le(dir, 0, CENTRAL_SIG);
    u16le(dir, 4, 20);
    u16le(dir, 6, 20);
    u16le(dir, 8, 0x0800);
    u16le(dir, 10, method);
    u16le(dir, 12, DOS_TIME);
    u16le(dir, 14, DOS_DATE);
    u32le(dir, 16, crc);
    u32le(dir, 20, payload.length);
    u32le(dir, 24, raw.length);
    u16le(dir, 28, nameBytes.length);
    u16le(dir, 30, 0); // extra length
    u16le(dir, 32, 0); // comment length
    u16le(dir, 34, 0); // disk number
    u16le(dir, 36, 0); // internal attributes
    u32le(dir, 38, 0); // external attributes
    u32le(dir, 42, offset);
    dir.set(nameBytes, 46);
    central.push(dir);

    offset += local.length + payload.length;
  }

  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  u32le(eocd, 0, EOCD_SIG);
  u16le(eocd, 4, 0);
  u16le(eocd, 6, 0);
  u16le(eocd, 8, entries.length);
  u16le(eocd, 10, entries.length);
  u32le(eocd, 12, centralSize);
  u32le(eocd, 16, offset);
  u16le(eocd, 20, 0);

  const total = chunks.reduce((s, c) => s + c.length, 0) + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...chunks, ...central, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** True when the bytes start with a ZIP local-file signature. */
export function looksLikeZip(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 0x03 || data[2] === 0x05);
}

/** Read a ZIP archive. Rejects path escapes and enforces bounded decompression limits. */
export async function readZip(data: Uint8Array, limits: Partial<ZipLimits> = {}): Promise<ZipEntry[]> {
  const cfg = { ...DEFAULT_ZIP_LIMITS, ...limits };
  if (data.byteLength > cfg.maxArchiveBytes) {
    throw new Error(`ZIP archive is larger than the ${cfg.maxArchiveBytes} byte limit`);
  }
  let eocd = -1;
  for (let i = data.length - 22; i >= 0; i -= 1) {
    if (readU32(data, i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('not a ZIP archive: end-of-central-directory record not found');

  const count = readU16(data, eocd + 10);
  if (count > cfg.maxEntries) {
    throw new Error(`ZIP archive has too many entries (${count}); limit is ${cfg.maxEntries}`);
  }
  let cursor = readU32(data, eocd + 16);
  const entries: ZipEntry[] = [];
  let totalBytes = 0;

  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > data.length) throw new Error('truncated ZIP central directory');
    if (readU32(data, cursor) !== CENTRAL_SIG) throw new Error('corrupt ZIP central directory entry');

    const method = readU16(data, cursor + 10);
    const crc = readU32(data, cursor + 16);
    const compressedSize = readU32(data, cursor + 20);
    const declaredUncompressed = readU32(data, cursor + 24);
    const nameLength = readU16(data, cursor + 28);
    const extraLength = readU16(data, cursor + 30);
    const commentLength = readU16(data, cursor + 32);
    const localOffset = readU32(data, cursor + 42);
    const path = decoder.decode(data.subarray(cursor + 46, cursor + 46 + nameLength));
    if (path.length > cfg.maxPathLength) {
      throw new Error(`ZIP entry path is longer than ${cfg.maxPathLength} characters`);
    }
    const depth = path.split('/').filter(Boolean).length;
    if (depth > cfg.maxPathDepth) {
      throw new Error(`ZIP entry path is deeper than ${cfg.maxPathDepth} levels`);
    }
    if (declaredUncompressed > cfg.maxEntryBytes) {
      throw new Error(`ZIP entry uncompressed size exceeds the ${cfg.maxEntryBytes} byte limit`);
    }
    if (
      method === 8
      && declaredUncompressed >= RATIO_CHECK_MIN_BYTES
      && declaredUncompressed > Math.max(1, compressedSize) * cfg.maxCompressionRatio
    ) {
      throw new Error(`ZIP entry compression ratio exceeds the ${cfg.maxCompressionRatio}:1 limit`);
    }

    cursor += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith('/')) {
      entries.push({ path, data: new Uint8Array(0) });
      continue;
    }

    // Re-read sizes from the local header, which is authoritative.
    if (readU32(data, localOffset) !== LOCAL_SIG) throw new Error(`corrupt local header for ${path}`);
    const localNameLength = readU16(data, localOffset + 26);
    const localExtraLength = readU16(data, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const payload = data.subarray(dataStart, dataStart + compressedSize);

    let content: Uint8Array;
    if (method === 0) {
      if (payload.byteLength > cfg.maxEntryBytes) {
        throw new Error(`ZIP entry uncompressed size exceeds the ${cfg.maxEntryBytes} byte limit`);
      }
      content = payload.slice();
    } else if (method === 8) {
      const remaining = Math.max(0, cfg.maxTotalBytes - totalBytes);
      content = await inflateRaw(payload, Math.min(cfg.maxEntryBytes, remaining));
    }
    else throw new Error(`unsupported ZIP compression method ${method} for ${path}`);

    if (content.byteLength >= RATIO_CHECK_MIN_BYTES
      && content.byteLength > Math.max(1, payload.byteLength) * cfg.maxCompressionRatio) {
      throw new Error(`ZIP entry compression ratio exceeds the ${cfg.maxCompressionRatio}:1 limit`);
    }
    totalBytes += content.byteLength;
    if (totalBytes > cfg.maxTotalBytes) {
      throw new Error(`ZIP archive uncompressed size exceeds the ${cfg.maxTotalBytes} byte limit`);
    }
    if (crc32(content) !== crc) throw new Error(`checksum mismatch for ${path}`);
    entries.push({ path, data: content });
  }

  return entries;
}

/**
 * Strip a single wrapping folder from an export archive.
 * `MyVault/note.md` becomes `note.md` so imports land at the vault root.
 */
export function stripCommonRoot(entries: readonly ZipEntry[]): ZipEntry[] {
  const files = entries.filter((e) => !e.path.endsWith('/'));
  if (files.length === 0) return [...entries];

  const roots = new Set(files.map((e) => e.path.replace(/\\/g, '/').split('/')[0]));
  if (roots.size !== 1) return [...entries];

  const [root] = [...roots];
  const prefix = `${root}/`;
  // A single root-level file (or a file named like the wrapping folder) is not
  // a wrapping folder: stripping it would turn its path into an empty string.
  if (!files.every((entry) => entry.path.replace(/\\/g, '/').startsWith(prefix))) return [...entries];
  return entries
    .filter((e) => e.path.startsWith(prefix) || e.path === root)
    .map((e) => ({ path: e.path.slice(prefix.length), data: e.data }));
}

/**
 * Reject absolute paths, `..` traversal and hidden path segments before writing
 * anything to disk. Hidden top-level directories are app/plugin infrastructure
 * (for example `.open-obsidian/plugins`), not note content, so archives must
 * never overwrite them.
 */
export function sanitizeArchivePath(path: string): string | null {
  if (path === '' || path.includes('\0')) return null;
  const unified = path.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[a-z]:/i.test(unified)) return null;

  const segments = unified.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.some((s) => s === '..')) return null;
  if (segments.some((s) => s.startsWith('.'))) return null;
  return segments.join('/');
}
