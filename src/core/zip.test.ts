import { describe, expect, it } from 'vitest';
import { createZip, crc32, looksLikeZip, readZip, sanitizeArchivePath, stripCommonRoot } from './zip';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('crc32', () => {
  it('matches the known checksum for a standard vector', () => {
    // The canonical CRC-32 check value for the input "123456789".
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
  });

  it('returns 0 for empty input', () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe('zip round trip', () => {
  it('stores and reads entries', async () => {
    const zip = await createZip([
      { path: 'Vault/a.md', data: encoder.encode('# A') },
      { path: 'Vault/nested/b.md', data: encoder.encode('# B') },
    ]);

    expect(looksLikeZip(zip)).toBe(true);
    const entries = await readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(['Vault/a.md', 'Vault/nested/b.md']);
    expect(decoder.decode(entries[1].data)).toBe('# B');
  });

  it('round-trips through deflate when the content is large', async () => {
    const body = 'local-first markdown knowledge base '.repeat(200);
    const zip = await createZip([{ path: 'big.md', data: encoder.encode(body) }]);
    const [entry] = await readZip(zip);
    expect(decoder.decode(entry.data)).toBe(body);
  });

  it('round-trips unicode content', async () => {
    const body = '# 知识库\n\n本地优先的 Markdown 笔记应用 ✅';
    const zip = await createZip([{ path: 'zh.md', data: encoder.encode(body) }]);
    const [entry] = await readZip(zip);
    expect(decoder.decode(entry.data)).toBe(body);
  });

  it('preserves directory entries as empty', async () => {
    const zip = await createZip([
      { path: 'dir/', data: new Uint8Array(0) },
      { path: 'dir/file.md', data: encoder.encode('x') },
    ]);
    const entries = await readZip(zip);
    expect(entries[0].path).toBe('dir/');
    expect(entries[0].data).toHaveLength(0);
  });

  it('rejects data that is not a zip archive', async () => {
    await expect(readZip(encoder.encode('definitely not a zip file at all'))).rejects.toThrow(/ZIP/);
  });

  it('detects corrupt payloads through the checksum', async () => {
    const zip = await createZip([{ path: 'a.md', data: encoder.encode('hello world hello world') }]);
    // Flip a byte inside the payload region to force a CRC mismatch.
    const corrupt = zip.slice();
    corrupt[40] ^= 0xff;
    await expect(readZip(corrupt)).rejects.toThrow(/checksum mismatch|corrupt/);
  });

  it('works with compression disabled', async () => {
    const zip = await createZip([{ path: 'a.md', data: encoder.encode('stored') }], { compress: false });
    const [entry] = await readZip(zip);
    expect(decoder.decode(entry.data)).toBe('stored');
  });
});

describe('stripCommonRoot', () => {
  it('removes a single wrapping folder', () => {
    const entries = [
      { path: 'MyVault/a.md', data: encoder.encode('a') },
      { path: 'MyVault/sub/b.md', data: encoder.encode('b') },
    ];
    expect(stripCommonRoot(entries).map((e) => e.path)).toEqual(['a.md', 'sub/b.md']);
  });

  it('leaves archives without a common root alone', () => {
    const entries = [
      { path: 'one/a.md', data: encoder.encode('a') },
      { path: 'two/b.md', data: encoder.encode('b') },
    ];
    expect(stripCommonRoot(entries)).toHaveLength(2);
  });

  it('keeps a single root-level file intact', () => {
    const entries = [{ path: 'note.md', data: encoder.encode('a') }];
    expect(stripCommonRoot(entries)).toEqual(entries);
  });

  it('keeps a same-named root file plus nested files intact', () => {
    const entries = [
      { path: 'root', data: encoder.encode('file') },
      { path: 'root/a.md', data: encoder.encode('a') },
    ];
    expect(stripCommonRoot(entries)).toEqual(entries);
  });
});

describe('readZip limits', () => {
  it('rejects too many entries', async () => {
    const zip = await createZip([
      { path: 'one.md', data: encoder.encode('1') },
      { path: 'two.md', data: encoder.encode('2') },
      { path: 'three.md', data: encoder.encode('3') },
    ]);
    await expect(readZip(zip, { maxEntries: 2 })).rejects.toThrow(/too many entries/);
  });

  it('rejects too deep and too long paths before unpacking', async () => {
    const deep = await createZip([{ path: 'a/b/c/d/note.md', data: encoder.encode('x') }]);
    await expect(readZip(deep, { maxPathDepth: 4 })).rejects.toThrow(/deeper/);
    const long = await createZip([{ path: 'a/very-long-note-name.md', data: encoder.encode('x') }]);
    await expect(readZip(long, { maxPathLength: 8 })).rejects.toThrow(/longer/);
  });

  it('rejects a deflate bomb by compression ratio', async () => {
    const bomb = await createZip([{ path: 'bomb.txt', data: new Uint8Array(200_000) }]);
    expect(bomb.byteLength).toBeLessThan(20_000);
    await expect(readZip(bomb)).rejects.toThrow(/compression ratio/);
  });

  it('bounds actual decompressed output even when the header lies about its size', async () => {
    const bomb = await createZip([{ path: 'lying-bomb.txt', data: new Uint8Array(200_000) }]);
    // Lower the central-directory uncompressed size below the ratio check. The
    // stream must still stop at maxEntryBytes instead of inflating everything.
    const patched = bomb.slice();
    let central = -1;
    for (let i = 0; i + 4 <= patched.length; i += 1) {
      if (patched[i] === 0x50 && patched[i + 1] === 0x4b && patched[i + 2] === 0x01 && patched[i + 3] === 0x02) {
        central = i;
        break;
      }
    }
    expect(central).toBeGreaterThanOrEqual(0);
    patched[central + 24] = 0x00;
    patched[central + 25] = 0x04;
    patched[central + 26] = 0x00;
    patched[central + 27] = 0x00;
    await expect(readZip(patched, { maxEntryBytes: 10_000 })).rejects.toThrow(/exceeds the 10000 byte limit/);
  });

  it('rejects archives larger than the compressed size limit', async () => {
    const zip = await createZip([{ path: 'a.md', data: encoder.encode('hello') }], { compress: false });
    await expect(readZip(zip, { maxArchiveBytes: zip.byteLength - 1 })).rejects.toThrow(/larger than/);
  });
});

describe('sanitizeArchivePath', () => {
  it('accepts safe relative paths', () => {
    expect(sanitizeArchivePath('notes/a.md')).toBe('notes/a.md');
    expect(sanitizeArchivePath('./notes/a.md')).toBe('notes/a.md');
  });

  it('rejects traversal and absolute paths', () => {
    expect(sanitizeArchivePath('../escape.md')).toBeNull();
    expect(sanitizeArchivePath('a/../../b.md')).toBeNull();
    expect(sanitizeArchivePath('/etc/passwd')).toBeNull();
    expect(sanitizeArchivePath('')).toBeNull();
  });

  it('rejects hidden paths, including plugin infrastructure', () => {
    expect(sanitizeArchivePath('.open-obsidian/plugins/demo/main.js')).toBeNull();
    expect(sanitizeArchivePath('./.open-obsidian/plugins/demo/main.js')).toBeNull();
    expect(sanitizeArchivePath('Lava/.open-obsidian/plugins/demo/main.js')).toBeNull();
    expect(sanitizeArchivePath('.OPEN-OBSIDIAN/plugins/demo/main.js')).toBeNull();
    expect(sanitizeArchivePath('.git/config')).toBeNull();
    expect(sanitizeArchivePath('notes/.hidden/secret.md')).toBeNull();
    expect(sanitizeArchivePath('notes/Обычная.md')).toBe('notes/Обычная.md');
  });
});
