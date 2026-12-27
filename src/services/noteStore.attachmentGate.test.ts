import { describe, expect, it } from 'vitest';
import { NoteStore } from './noteStore';
import { MemoryVault } from './vaultAdapter';

describe('NoteStore.saveAttachment', () => {
  it('saves photo, video and generic local attachments and notifies subscribers', async () => {
    const original = '# Заметка\n\nТекст';
    const vault = new MemoryVault('test', [['Заметка.md', original]]);
    const store = new NoteStore(vault);
    await store.load();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    const files: [string, string][] = [
      ['attachments/photo.jpg', 'data:image/jpeg;base64,AAAA'],
      ['attachments/video.mp4', 'data:video/mp4;base64,BBBB'],
      ['attachments/document.pdf', 'data:application/pdf;base64,CCCC'],
    ];
    for (const [path, dataUrl] of files) {
      await store.saveAttachment(path, dataUrl);
      expect(vault.files.get(path)).toBe(dataUrl);
    }

    expect(notifications).toBe(files.length);
    expect(store.getState().folders).toContain('attachments');
    expect(await vault.read('Заметка.md')).toBe(original);
    unsubscribe();
  });

  it('still rejects paths outside the attachments directory', async () => {
    const vault = new MemoryVault('test', []);
    const store = new NoteStore(vault);
    await store.load();

    await expect(store.saveAttachment('photo.jpg', 'data:image/jpeg;base64,AAAA')).rejects.toThrow('Неподдерживаемый путь вложения');
    expect(vault.files.has('photo.jpg')).toBe(false);
  });

  it('keeps already stored attachments readable', async () => {
    const vault = new MemoryVault('test', [
      ['Заметка.md', '![Фото](attachments/photo.jpg)'],
      ['attachments/photo.jpg', 'data:image/jpeg;base64,AAAA'],
    ]);
    const store = new NoteStore(vault);
    await store.load();

    expect(await store.getAdapter().read('attachments/photo.jpg')).toBe('data:image/jpeg;base64,AAAA');
  });
});
