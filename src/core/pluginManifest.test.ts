import { describe, expect, it } from 'vitest';
import { checkPluginCompatibility, compareVersions, isSafeRelativePath, parsePluginManifest, pluginDirectory } from './pluginManifest';

const VALID = {
  id: 'word-count',
  name: 'Word Count',
  version: '1.0.0',
  description: 'Counts words',
  author: 'someone',
  minAppVersion: '0.1.0',
  isDesktopOnly: false,
};

describe('parsePluginManifest', () => {
  it('accepts a complete manifest', () => {
    const result = parsePluginManifest(VALID);
    expect(result.errors).toEqual([]);
    expect(result.manifest).toEqual(VALID);
  });

  it('parses a JSON string', () => {
    const result = parsePluginManifest(JSON.stringify(VALID));
    expect(result.manifest?.id).toBe('word-count');
  });

  it('reports invalid JSON instead of throwing', () => {
    const result = parsePluginManifest('{ not json');
    expect(result.manifest).toBeNull();
    expect(result.errors[0]).toMatch(/not valid JSON/);
  });

  it('rejects non-object manifests', () => {
    expect(parsePluginManifest('[1,2]').manifest).toBeNull();
    expect(parsePluginManifest(null).manifest).toBeNull();
  });

  it('requires id, name and version', () => {
    const result = parsePluginManifest({});
    expect(result.manifest).toBeNull();
    expect(result.errors).toEqual(
      expect.arrayContaining([expect.stringContaining('"id"'), expect.stringContaining('"name"'), expect.stringContaining('"version"')]),
    );
  });

  it('rejects an unsafe id', () => {
    const result = parsePluginManifest({ ...VALID, id: '../escape' });
    expect(result.manifest).toBeNull();
    expect(result.errors[0]).toMatch(/lowercase letters/);
  });

  it('rejects a malformed version', () => {
    const result = parsePluginManifest({ ...VALID, version: 'not-a-version' });
    expect(result.manifest).toBeNull();
    expect(result.errors[0]).toMatch(/not a valid version/);
  });

  it('rejects a non-boolean isDesktopOnly', () => {
    const result = parsePluginManifest({ ...VALID, isDesktopOnly: 'yes' });
    expect(result.manifest).toBeNull();
    expect(result.errors[0]).toMatch(/must be true or false/);
  });

  it('warns when the id differs from the directory name', () => {
    const result = parsePluginManifest(VALID, 'different-dir');
    expect(result.manifest).not.toBeNull();
    expect(result.warnings[0]).toMatch(/does not match its directory name/);
  });

  it('warns about unknown fields without failing', () => {
    const result = parsePluginManifest({ ...VALID, mystery: 1 });
    expect(result.manifest).not.toBeNull();
    expect(result.warnings[0]).toMatch(/unknown manifest field "mystery"/);
  });

  it('applies defaults for optional fields', () => {
    const result = parsePluginManifest({ id: 'a', name: 'A', version: '0.1.0' });
    expect(result.manifest).toMatchObject({
      author: '',
      description: '',
      minAppVersion: '0.1.0',
      isDesktopOnly: false,
    });
  });
});

describe('compareVersions', () => {
  it('orders versions numerically', () => {
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
  });

  it('treats missing parts as zero', () => {
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });
});

describe('checkPluginCompatibility', () => {
  it('allows plugins built for the current or an older Lava release', () => {
    expect(checkPluginCompatibility('0.1.0')).toBeNull();
    expect(checkPluginCompatibility('0.6.0')).toBeNull();
  });

  it('blocks a plugin that requires a newer Lava release', () => {
    const message = checkPluginCompatibility('0.7.0');
    expect(message).toContain('0.7.0');
    expect(message).toContain('0.6.0');
  });
});

describe('isSafeRelativePath', () => {
  it('accepts ordinary relative paths', () => {
    expect(isSafeRelativePath('main.js')).toBe(true);
    expect(isSafeRelativePath('assets/icon.svg')).toBe(true);
  });

  it('rejects traversal, absolute and empty paths', () => {
    expect(isSafeRelativePath('../secret')).toBe(false);
    expect(isSafeRelativePath('a/../../b')).toBe(false);
    expect(isSafeRelativePath('/etc/passwd')).toBe(false);
    expect(isSafeRelativePath('')).toBe(false);
  });
});

describe('pluginDirectory', () => {
  it('builds the conventional plugin path', () => {
    expect(pluginDirectory('word-count')).toBe('.open-obsidian/plugins/word-count');
  });
});
