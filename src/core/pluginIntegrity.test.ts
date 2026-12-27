import { describe, expect, it } from 'vitest';
import {
  PINNED_CATALOG_PLUGINS,
  resolveCatalogZipUrl,
  sha256Hex,
  verifyCatalogArtifactBytes,
  verifyCatalogArtifactMetadata,
  type PinnedCatalog,
  type PinnedPluginArtifact,
} from './pluginIntegrity';

const BASE = 'https://xbooru.github.io/lava/';
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const oldDemoPin: PinnedPluginArtifact = { version: '0.9.0', zip: './plugins/demo-old.zip', size: 3, sha256: ABC_SHA256 };
const demoPin: PinnedCatalog = {
  demo: [
    oldDemoPin,
    { version: '1.0.0', zip: './plugins/demo.zip', size: 3, sha256: ABC_SHA256 },
  ],
};
const demoEntry = {
  id: 'demo',
  version: '1.0.0',
  zip: './plugins/demo.zip',
  size: 3,
  sha256: ABC_SHA256,
};

describe('catalog plugin integrity', () => {
  it('hashes with SHA-256 and verifies exact pinned bytes', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(ABC_SHA256);
    const good = await verifyCatalogArtifactBytes(demoEntry, new TextEncoder().encode('abc'), BASE, demoPin);
    expect(good.ok).toBe(true);

    const badHash = await verifyCatalogArtifactBytes(
      demoEntry,
      new TextEncoder().encode('abd'),
      BASE,
      demoPin,
    );
    expect(badHash.ok).toBe(false);
    if (!badHash.ok) expect(badHash.reason).toContain('SHA-256');

    const badSize = await verifyCatalogArtifactBytes(
      demoEntry,
      new TextEncoder().encode('abcd'),
      BASE,
      demoPin,
    );
    expect(badSize.ok).toBe(false);
  });

  it('rejects changed metadata, unknown plugins and substituted versions', () => {
    expect(verifyCatalogArtifactMetadata(demoEntry, BASE, demoPin).ok).toBe(true);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, sha256: '0'.repeat(64) }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, size: 4 }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, version: '1.0.1' }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, id: 'unknown' }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, sha256: undefined }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, size: undefined }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, version: '0.8.0' }, BASE, demoPin).ok).toBe(false);
    expect(verifyCatalogArtifactMetadata(demoEntry, BASE, demoPin).ok).toBe(true);
  });

  it('fixes archives to plugins/ on the app origin', () => {
    expect(resolveCatalogZipUrl('./plugins/demo.zip', BASE)).toBe('https://xbooru.github.io/lava/plugins/demo.zip');
    expect(resolveCatalogZipUrl('https://xbooru.github.io/lava/plugins/demo.zip', BASE)).toBe(
      'https://xbooru.github.io/lava/plugins/demo.zip',
    );
    expect(resolveCatalogZipUrl('https://evil.example/lava/plugins/demo.zip', BASE)).toBeNull();
    expect(resolveCatalogZipUrl('//evil.example/lava/plugins/demo.zip', BASE)).toBeNull();
    expect(resolveCatalogZipUrl('javascript:alert(1)', BASE)).toBeNull();
    expect(resolveCatalogZipUrl('../secret.zip', BASE)).toBeNull();
    expect(resolveCatalogZipUrl('/other/demo.zip', BASE)).toBeNull();
    expect(resolveCatalogZipUrl('', BASE)).toBeNull();
    expect(verifyCatalogArtifactMetadata({ ...demoEntry, zip: 'https://evil.example/plugins/demo.zip' }, BASE, demoPin).ok).toBe(false);
  });

  it('pins the currently published free catalog plugins', () => {
    expect(Object.keys(PINNED_CATALOG_PLUGINS).sort()).toEqual([
      'lava-graph',
      'lava-iconize',
      'lava-reader',
      'lava-shift',
      'lava-vibe',
    ]);
    for (const [id, pins] of Object.entries(PINNED_CATALOG_PLUGINS)) {
      expect(pins.length).toBeGreaterThan(0);
      for (const pin of pins) {
        expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(pin.size).toBeGreaterThan(0);
        expect(pin.zip).toBe(`./plugins/${id}.zip`);
      }
    }
  });
});
