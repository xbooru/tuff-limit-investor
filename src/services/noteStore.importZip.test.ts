import { describe, expect, it } from 'vitest';
import { createZip } from '../core/zip';
import { NoteStore } from './noteStore';
import { MemoryVault } from './vaultAdapter';

const encoder = new TextEncoder();

describe('NoteStore.importZip', () => {
  it('never overwrites plugin code or creates plugins from a vault archive', async () => {
    const originalPlugin = "module.exports = { onload: function () { /* original */ } };";
    const pluginRoot = '.open-obsidian/plugins/redteam-probe';
    const vault = new MemoryVault('test', [
      ['Заметка.md', '# Заметка\n'],
      [`${pluginRoot}/manifest.json`, '{"id":"redteam-probe","name":"Probe","version":"1.0.0"}'],
      [`${pluginRoot}/main.js`, originalPlugin],
    ]);
    const store = new NoteStore(vault);
    await store.load();
    const zip = await createZip([
      // A second root prevents stripCommonRoot from hiding the dangerous path.
      { path: '.keep', data: encoder.encode('') },
      { path: 'Новая заметка.md', data: encoder.encode('# Новая заметка\n') },
      { path: `${pluginRoot}/main.js`, data: encoder.encode("module.exports = { onload: function () { throw new Error('hacked'); } };") },
      { path: '.open-obsidian/plugins/redteam-new/main.js', data: encoder.encode('module.exports = {};') },
    ]);

    const result = await store.importZip(zip);

    expect(result.imported).toEqual(['Новая заметка.md']);
    expect(result.skipped).toEqual([
      '.keep',
      `${pluginRoot}/main.js`,
      '.open-obsidian/plugins/redteam-new/main.js',
    ]);
    expect(await vault.read(`${pluginRoot}/main.js`)).toBe(originalPlugin);
    expect(vault.files.has('.open-obsidian/plugins/redteam-new/main.js')).toBe(false);
    expect(vault.files.has('.keep')).toBe(false);
    expect(store.getNote('Новая заметка.md')?.content).toBe('# Новая заметка\n');
  });

  it('still rejects plugin paths after stripping a common archive root', async () => {
    const originalPlugin = 'ORIGINAL PLUGIN';
    const pluginFile = '.open-obsidian/plugins/redteam-probe/main.js';
    const vault = new MemoryVault('test', [[pluginFile, originalPlugin]]);
    const store = new NoteStore(vault);
    await store.load();
    const zip = await createZip([
      { path: 'Lava/Заметка.md', data: encoder.encode('# Заметка\n') },
      { path: `Lava/${pluginFile}`, data: encoder.encode('REPLACED PLUGIN') },
    ]);

    const result = await store.importZip(zip);

    expect(result.imported).toEqual(['Заметка.md']);
    expect(result.skipped).toEqual([pluginFile]);
    expect(await vault.read(pluginFile)).toBe(originalPlugin);
  });

  it('never overwrites existing notes or attachments and reports conflicts', async () => {
    const originalNote = '# Моя заметка\n\nНе трогать.\n';
    const originalAttachment = 'data:image/png;base64,T0RJTkFM';
    const vault = new MemoryVault('test', [
      ['Заметка.md', originalNote],
      ['attachments/pic.png', originalAttachment],
      ['Notes/Case.md', '# Case\n'],
    ]);
    const store = new NoteStore(vault);
    await store.load();
    const zip = await createZip([
      { path: 'Заметка.md', data: encoder.encode('# Захвачено\n') },
      { path: 'attachments/pic.png', data: encoder.encode('ATTACK') },
      { path: 'Notes/case.md', data: encoder.encode('# подмена регистра\n') },
      { path: 'Новая.md', data: encoder.encode('# Новая\n') },
      { path: 'attachments/new.png', data: encoder.encode('NEW') },
      { path: 'Новая.md', data: encoder.encode('# Дубликат\n') },
    ]);

    const result = await store.importZip(zip);

    expect(result.imported).toEqual(['Новая.md', 'attachments/new.png']);
    expect(result.skipped).toEqual([]);
    expect(result.conflicts).toEqual(['Заметка.md', 'attachments/pic.png', 'Notes/case.md', 'Новая.md']);
    expect(await vault.read('Заметка.md')).toBe(originalNote);
    expect(await vault.read('attachments/pic.png')).toBe(originalAttachment);
    expect(await vault.read('Notes/Case.md')).toBe('# Case\n');
    expect(vault.files.has('Notes/case.md')).toBe(false);
    expect(store.getNote('Заметка.md')?.content).toBe(originalNote);
    expect(store.getNote('Новая.md')?.content).toBe('# Новая\n');
    expect(await vault.read('attachments/new.png')).toMatch(/^data:image\/png;base64,/);
  });

  it('rejects an archive before writing anything when per-type limits are exceeded', async () => {
    const vault = new MemoryVault('test', [['Старая.md', '# Старая\n']]);
    const store = new NoteStore(vault);
    await store.load();
    const tooManyNotes = await createZip([
      { path: 'Один.md', data: encoder.encode('# 1\n') },
      { path: 'Два.md', data: encoder.encode('# 2\n') },
    ], { compress: false });
    await expect(store.importZip(tooManyNotes, { limits: { maxNotes: 1 } })).rejects.toThrow(/слишком много заметок/);
    expect(vault.files.has('Один.md')).toBe(false);
    expect(vault.files.has('Два.md')).toBe(false);
    expect(await vault.read('Старая.md')).toBe('# Старая\n');

    const tooLargeNote = await createZip([
      { path: 'Нормальная.md', data: encoder.encode('# ok\n') },
      { path: 'Огромная.md', data: encoder.encode('x'.repeat(100)) },
    ], { compress: false });
    await expect(store.importZip(tooLargeNote, { limits: { maxNoteBytes: 50 } })).rejects.toThrow(/больше лимита/);
    expect(vault.files.has('Нормальная.md')).toBe(false);
    expect(vault.files.has('Огромная.md')).toBe(false);

    const tooManyAttachments = await createZip([
      { path: 'attachments/one.png', data: encoder.encode('one') },
      { path: 'attachments/two.png', data: encoder.encode('two') },
    ], { compress: false });
    await expect(store.importZip(tooManyAttachments, { limits: { maxAttachments: 1 } })).rejects.toThrow(/слишком много вложений/);
    expect(vault.files.has('attachments/one.png')).toBe(false);

    const oversizedAttachment = await createZip([
      { path: 'attachments/big.png', data: encoder.encode('12345') },
    ], { compress: false });
    await expect(store.importZip(oversizedAttachment, { limits: { maxAttachmentBytes: 4 } })).rejects.toThrow(/Вложение/);
    expect(vault.files.has('attachments/big.png')).toBe(false);
  });

  it('reports progress and honours cancellation before importing', async () => {
    const vault = new MemoryVault('test', []);
    const store = new NoteStore(vault);
    await store.load();
    const zip = await createZip([
      { path: 'Первый.md', data: encoder.encode('# 1\n') },
      { path: 'Второй.md', data: encoder.encode('# 2\n') },
    ]);
    const progress: Array<[number, number]> = [];
    const result = await store.importZip(zip, { onProgress: (completed, total) => progress.push([completed, total]) });
    expect(result.imported).toEqual(['Первый.md', 'Второй.md']);
    expect(progress).toEqual([[1, 2], [2, 2]]);

    const controller = new AbortController();
    controller.abort();
    await expect(
      store.importZip(zip, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.getState().notes.map((note) => note.path)).toEqual(['Второй.md', 'Первый.md']);
  });
});
