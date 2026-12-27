import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IdbStore } from '../core/idb';
import { readZip } from '../core/zip';
import { NoteStore } from './noteStore';
import { MemoryVault } from './vaultAdapter';
import { SecretVault } from './secretVault';

const PASS = 'correct horse battery staple';
let dbSequence = 0;
function newIdb(): IdbStore {
  return new IdbStore({ dbName: `lava-secret-test-${Date.now()}-${dbSequence++}` });
}

async function readyVault(options: { autoLockMs?: number; hasLegacyPlugins?: () => boolean } = {}): Promise<{ idb: IdbStore; vault: SecretVault }> {
  const idb = newIdb();
  const vault = new SecretVault(idb, { autoLockMs: 0, ...options });
  await vault.initialize();
  return { idb, vault };
}

describe('SecretVault', () => {
  it('stores only ciphertext, locks and unlocks, and never enters NoteStore/search/export', async () => {
    const { idb, vault } = await readyVault();
    expect(vault.getState().status).toBe('uninitialized');
    await vault.createVault(PASS);
    expect(vault.getState().status).toBe('unlocked');

    const title = 'Мой банковский PIN';
    const content = 'PIN 4821 — не говорить никому';
    const note = await vault.createNote({ title, content });
    expect(await vault.readNote(note.id)).toMatchObject({ title, content });
    expect(await vault.listNotes()).toHaveLength(1);

    const stored = JSON.stringify(await idb.entries('secret-vault'));
    expect(stored).not.toContain('PIN');
    expect(stored).not.toContain('4821');
    expect(stored).not.toContain(title);
    expect(stored).not.toContain(PASS);
    expect(await idb.all('note-cache')).toEqual([]);

    const ordinary = new NoteStore(new MemoryVault('test', [['Обычная.md', '# Обычная\n']]));
    await ordinary.load();
    expect(ordinary.getState().notes.map((item) => item.path)).toEqual(['Обычная.md']);
    expect(ordinary.search('PIN')).toEqual([]);
    const exported = await readZip(await ordinary.exportZip('Lava'));
    expect(exported.map((entry) => new TextDecoder().decode(entry.data)).join('\n')).not.toContain('PIN');
    expect(exported.map((entry) => entry.path).join('\n')).not.toContain('PIN');

    await vault.lock();
    expect(vault.getState().status).toBe('locked');
    await expect(vault.listNotes()).rejects.toThrow('заблокировано');
    await expect(vault.readNote(note.id)).rejects.toThrow('заблокировано');

    const reopened = new SecretVault(idb, { autoLockMs: 0 });
    await reopened.initialize();
    expect(reopened.getState().status).toBe('locked');
    await expect(reopened.unlock('wrong password')).rejects.toThrow();
    expect(reopened.getState().status).toBe('locked');
    await reopened.unlock(PASS);
    expect((await reopened.listNotes())[0]).toMatchObject({ title, content });
  });

  it('detects tampered ciphertext and invalidates on auto-lock', async () => {
    const { idb, vault } = await readyVault();
    await vault.createVault(PASS);
    const note = await vault.createNote({ title: 'PIN', content: '4821' });
    const raw = await idb.get<{ version: number; nonce: string; ciphertext: string }>('secret-vault', `secret:note:${note.id}`);
    expect(raw).toBeTruthy();
    const cipher = atob(raw!.ciphertext);
    const changed = String.fromCharCode(cipher.charCodeAt(0) ^ 1) + cipher.slice(1);
    await idb.put('secret-vault', `secret:note:${note.id}`, { ...raw, ciphertext: btoa(changed) });
    await expect(vault.readNote(note.id)).rejects.toThrow(/Неверный пароль|повреждённые/);

    const auto = new SecretVault(newIdb(), { autoLockMs: 30 });
    await auto.initialize();
    await auto.createVault(PASS);
    expect(auto.getState().status).toBe('unlocked');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(auto.getState().status).toBe('locked');
  });

  it('fails closed when legacy plugins are installed or crypto is unavailable', async () => {
    let pluginsPresent = true;
    const blocked = await readyVault({ hasLegacyPlugins: () => pluginsPresent });
    await expect(blocked.vault.createVault(PASS)).rejects.toThrow(/плагины/);
    expect(blocked.vault.getState().status).toBe('uninitialized');

    pluginsPresent = false;
    await blocked.vault.createVault(PASS);
    await blocked.vault.lock();
    pluginsPresent = true;
    await expect(blocked.vault.unlock(PASS)).rejects.toThrow(/плагины/);
    expect(blocked.vault.getState().status).toBe('locked');

    const originalSubtle = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    if (originalSubtle?.configurable) {
      try {
        Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
        const noCrypto = new SecretVault(newIdb(), { autoLockMs: 0 });
        await noCrypto.initialize();
        expect(noCrypto.getState().status).toBe('error');
        await expect(noCrypto.createVault(PASS)).rejects.toThrow(/Шифрование недоступно/);
      } finally {
        Object.defineProperty(globalThis.crypto, 'subtle', originalSubtle);
      }
    }
  });

  it('M1: a lock during create/unlock wins over the pending KDF result', async () => {
    const idb = newIdb();
    const vault = new SecretVault(idb, { autoLockMs: 0 });
    await vault.initialize();
    const creating = vault.createVault(PASS);
    vault.lock();
    await expect(creating).rejects.toThrow(/заблокировано/);
    expect(vault.getState().status).not.toBe('unlocked');
    expect(await idb.get('secret-vault', 'meta')).toBeUndefined();

    await vault.createVault(PASS);
    await vault.lock();
    const unlocking = vault.unlock(PASS);
    vault.lock();
    await expect(unlocking).rejects.toThrow(/заблокировано/);
    expect(vault.getState().status).toBe('locked');
  });

  it('L1: pending read/list never return plaintext after lock', async () => {
    const { vault } = await readyVault();
    await vault.createVault(PASS);
    const note = await vault.createNote({ title: 'PIN', content: '4821' });
    const reading = vault.readNote(note.id);
    vault.lock();
    await expect(reading).rejects.toThrow(/заблокировано/);
    await vault.unlock(PASS);
    const listing = vault.listNotes();
    vault.lock();
    await expect(listing).rejects.toThrow(/заблокировано/);
    expect(vault.getState().status).toBe('locked');
  });

  it('M2: SecretVault methods re-check the legacy-plugin guard even when already unlocked', async () => {
    let pluginsPresent = false;
    const { vault } = await readyVault({ hasLegacyPlugins: () => pluginsPresent });
    await vault.createVault(PASS);
    const note = await vault.createNote({ title: 'PIN', content: '4821' });
    pluginsPresent = true;
    await expect(vault.listNotes()).rejects.toThrow(/плагины/);
    await expect(vault.readNote(note.id)).rejects.toThrow(/плагины/);
    await expect(vault.createNote({ title: 'x', content: 'y' })).rejects.toThrow(/плагины/);
  });

  it('L3: upgrades a real v1 IndexedDB without losing ordinary data and persists ciphertext', async () => {
    const name = `lava-upgrade-test-${Date.now()}`;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of ['prefs', 'sessions', 'note-cache']) request.result.createObjectStore(store);
      };
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('note-cache', 'readwrite');
        tx.objectStore('note-cache').put('# Обычная заметка', 'vault:note:Обычная.md');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
    const idb = new IdbStore({ dbName: name });
    const vault = new SecretVault(idb, { autoLockMs: 0 });
    await vault.initialize();
    expect(vault.getState().status).toBe('uninitialized');
    expect(await idb.get('note-cache', 'vault:note:Обычная.md')).toBe('# Обычная заметка');
    expect(await idb.get('secret-vault', 'meta')).toBeUndefined();
    await vault.createVault(PASS);
    await vault.createNote({ title: 'Мой PIN', content: '4821' });
    const stored = JSON.stringify(await idb.entries('secret-vault'));
    expect(stored).not.toContain('Мой PIN');
    expect(stored).not.toContain('4821');
    expect(await idb.get('note-cache', 'vault:note:Обычная.md')).toBe('# Обычная заметка');

    const reopenedIdb = new IdbStore({ dbName: name });
    const reopened = new SecretVault(reopenedIdb, { autoLockMs: 0 });
    await reopened.initialize();
    expect(reopened.getState().status).toBe('locked');
    await reopened.unlock(PASS);
    expect((await reopened.listNotes())[0]).toMatchObject({ title: 'Мой PIN', content: '4821' });
  });

  it('L4: fails closed instead of using the IdbStore memory fallback', async () => {
    class FallbackStore extends IdbStore {
      override get isFallback(): boolean {
        return true;
      }
    }
    const vault = new SecretVault(new FallbackStore({ dbName: `lava-fallback-${Date.now()}` }), { autoLockMs: 0 });
    await vault.initialize();
    expect(vault.getState().status).toBe('error');
    expect(vault.getState().error).toMatch(/IndexedDB/);
    await expect(vault.createVault(PASS)).rejects.toThrow(/IndexedDB/);
    expect(await vault.listNotes().catch((error) => error.message)).toMatch(/заблокировано/);
  });
});
