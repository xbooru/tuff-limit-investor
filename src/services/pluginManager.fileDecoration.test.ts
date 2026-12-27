import { describe, expect, it } from 'vitest';
import { NoteStore } from './noteStore';
import { PluginManager } from './pluginManager';
import { MemoryVault } from './vaultAdapter';

function manifest(id: string, name: string): string {
  return JSON.stringify({ id, name, version: '1.0.0', description: '', author: 'test', minAppVersion: '0.1.0', isDesktopOnly: false });
}

function pluginFiles(id: string, name: string, source: string): [string, string][] {
  const root = `.open-obsidian/plugins/${id}`;
  return [
    [`${root}/manifest.json`, manifest(id, name)],
    [`${root}/main.js`, source],
  ];
}

const alphaSource = [
  'module.exports = {',
  '  onload: function () {',
  "    app.workspace.registerFileDecorationProvider(function () { return { icon: 'OLD' }; });",
  '    app.workspace.registerFileDecorationProvider(function (path, kind) {',
  "      if (kind === 'folder' && path === 'Папка') return { icon: 'A', color: '#123456' };",
  "      if (kind === 'note' && path === 'Заметка.md') return '★';",
  "      if (path === 'throw.md') throw new Error('boom');",
  "      if (path === 'garbage.md') return { icon: 42 };",
  '      return null;',
  '    });',
  '  },',
  '};',
].join('\n');

const betaSource = [
  'module.exports = {',
  '  onload: function () {',
  "    app.workspace.registerFileDecorationProvider(function () { return { icon: 'B', color: 'rgb(1, 2, 3)' }; });",
  '  },',
  '};',
].join('\n');

async function setup(): Promise<{ vault: MemoryVault; manager: PluginManager }> {
  const vault = new MemoryVault('test', [
    ['Заметка.md', '# Заметка\n'],
    ...pluginFiles('alpha', 'Альфа', alphaSource),
    ...pluginFiles('beta', 'Бета', betaSource),
  ]);
  const store = new NoteStore(vault);
  await store.load();
  const manager = new PluginManager(store);
  await manager.scan();
  expect(manager.getState().statuses.every((status) => status.state === 'loaded')).toBe(true);
  return { vault, manager };
}

describe('PluginManager file decoration registry', () => {
  it('returns the first registered valid decoration and replaces a provider on re-registration', async () => {
    const { manager } = await setup();

    expect(manager.getFileDecoration('Папка', 'folder')).toEqual({ icon: 'A', color: '#123456' });
    expect(manager.getFileDecoration('Заметка.md', 'note')).toEqual({ icon: '★' });
  });

  it('skips null, throwing and invalid providers and falls back to the default view when none match', async () => {
    const { manager } = await setup();
    const beta = { icon: 'B', color: 'rgb(1, 2, 3)' };

    expect(manager.getFileDecoration('only-beta.md', 'note')).toEqual(beta);
    expect(manager.getFileDecoration('throw.md', 'note')).toEqual(beta);
    expect(manager.getFileDecoration('garbage.md', 'note')).toEqual(beta);

    await manager.setEnabled('beta', false);
    expect(manager.getFileDecoration('throw.md', 'note')).toBeNull();
    expect(manager.getFileDecoration('garbage.md', 'note')).toBeNull();
    expect(manager.getFileDecoration('Папка', 'folder')).toEqual({ icon: 'A', color: '#123456' });
  });

  it('clears providers on disable, uninstall/rescan and reset', async () => {
    const { vault, manager } = await setup();
    const beta = { icon: 'B', color: 'rgb(1, 2, 3)' };

    await manager.setEnabled('alpha', false);
    expect(manager.getFileDecoration('Папка', 'folder')).toEqual(beta);

    await manager.setEnabled('beta', false);
    expect(manager.getFileDecoration('Папка', 'folder')).toBeNull();

    await manager.setEnabled('alpha', true);
    expect(manager.getFileDecoration('Папка', 'folder')).toEqual({ icon: 'A', color: '#123456' });

    await manager.setEnabled('beta', true);
    expect(manager.getFileDecoration('Папка', 'folder')).toEqual({ icon: 'A', color: '#123456' });

    // Removing beta's files makes the next scan drop its provider.
    for (const path of [...vault.files.keys()]) {
      if (path.startsWith('.open-obsidian/plugins/beta/')) vault.files.delete(path);
    }
    await manager.scan();
    expect(manager.getFileDecoration('only-beta.md', 'note')).toBeNull();
    expect(manager.getFileDecoration('Папка', 'folder')).toEqual({ icon: 'A', color: '#123456' });

    manager.reset();
    expect(manager.getFileDecoration('Папка', 'folder')).toBeNull();
  });

  it('returns the default view when no provider is registered', async () => {
    const store = new NoteStore(new MemoryVault('test', [['Заметка.md', '# Заметка\n']]));
    await store.load();
    const manager = new PluginManager(store);
    await manager.scan();
    expect(manager.getFileDecoration('Заметка.md', 'note')).toBeNull();
    expect(manager.getFileDecoration('Папка', 'folder')).toBeNull();
  });

  it('M2: runs the host security barrier before plugin code and fails closed', async () => {
    const probeSource = [
      "const g = [].filter.constructor('return globalThis')();",
      "g.__barrierProbe = 'code-ran';",
      'module.exports = { onload: function () { g.__barrierProbe = "onload-ran"; } };',
    ].join('\n');
    const vault = new MemoryVault('test', [
      ['Заметка.md', '# Заметка\n'],
      ...pluginFiles('probe', 'Probe', probeSource),
    ]);
    const store = new NoteStore(vault);
    await store.load();
    delete (globalThis as unknown as { __barrierProbe?: string }).__barrierProbe;
    const manager = new PluginManager(store);
    let calls = 0;
    manager.setSecurityBarrier(() => {
      calls += 1;
      return false;
    });
    await manager.scan();
    expect(calls).toBeGreaterThan(0);
    expect(manager.getState().statuses[0]).toMatchObject({ state: 'error', enabled: false });
    expect((globalThis as unknown as { __barrierProbe?: string }).__barrierProbe).toBeUndefined();

    const disabledManager = new PluginManager(store);
    await disabledManager.scan({ autoEnable: false });
    let enableCalls = 0;
    disabledManager.setSecurityBarrier(() => {
      enableCalls += 1;
      return false;
    });
    await disabledManager.setEnabled('probe', true);
    expect(enableCalls).toBeGreaterThan(0);
    expect(disabledManager.getState().statuses.find((status) => status.id === 'probe')).toMatchObject({ state: 'error', enabled: false });
    expect((globalThis as unknown as { __barrierProbe?: string }).__barrierProbe).toBeUndefined();
  });
});
