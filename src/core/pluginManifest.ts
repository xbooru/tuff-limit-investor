/**
 * Plugin manifest parsing and validation.
 *
 * A plugin lives in `<vault>/.open-obsidian/plugins/<id>/` and ships a
 * `manifest.json` plus a `main.js`. This module turns untrusted JSON into a
 * validated manifest, or into a list of human-readable errors that the plugin
 * manager surfaces instead of crashing the app.
 */

import { APP_VERSION } from './version';

export interface PluginManifest {
  /** Directory name. Must be a safe path segment. */
  id: string;
  /** Display name. */
  name: string;
  /** Semver-ish version string. */
  version: string;
  description: string;
  author: string;
  /** Minimum host version the plugin requires. */
  minAppVersion: string;
  /** When true the plugin is hidden on hosts without a filesystem. */
  isDesktopOnly: boolean;
}

export interface ManifestResult {
  manifest: PluginManifest | null;
  errors: string[];
  warnings: string[];
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION_PATTERN = /^\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?$/;

const DEFAULT_MANIFEST: PluginManifest = {
  id: '',
  name: '',
  version: '0.0.0',
  description: '',
  author: '',
  minAppVersion: '0.1.0',
  isDesktopOnly: false,
};

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Compare two dotted version strings; missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const na = Number(pa[i] ?? 0);
    const nb = Number(pb[i] ?? 0);
    if (Number.isNaN(na) || Number.isNaN(nb)) {
      const sa = pa[i] ?? '';
      const sb = pb[i] ?? '';
      if (sa === sb) continue;
      return sa < sb ? -1 : 1;
    }
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

/**
 * A plugin declares the minimum Lava release it was built for.
 * Never load an incompatible bundle: report it in the plugin list instead.
 */
export function checkPluginCompatibility(minAppVersion: string, appVersion = APP_VERSION): string | null {
  if (compareVersions(minAppVersion, appVersion) > 0) {
    return `Плагин требует Lava ${minAppVersion} или новее, установлена ${appVersion}. Обнови Lava или плагин.`;
  }
  return null;
}

/**
 * Validate raw manifest JSON.
 * Never throws — failures are reported through `errors`.
 */
export function parsePluginManifest(raw: unknown, directoryId?: string): ManifestResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (error) {
      return { manifest: null, errors: [`manifest.json is not valid JSON: ${(error as Error).message}`], warnings };
    }
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { manifest: null, errors: ['manifest.json must contain a JSON object'], warnings };
  }

  const obj = raw as Record<string, unknown>;

  const id = asString(obj.id) ?? '';
  if (!id) {
    errors.push('missing required field "id"');
  } else if (!ID_PATTERN.test(id)) {
    errors.push(`field "id" must be lowercase letters, digits and dashes (got ${JSON.stringify(id)})`);
  }
  if (directoryId && id && directoryId !== id) {
    warnings.push(`manifest id "${id}" does not match its directory name "${directoryId}"`);
  }

  const name = asString(obj.name) ?? '';
  if (!name) errors.push('missing required field "name"');
  else if (name.length > 120) errors.push('field "name" must be 120 characters or fewer');

  const version = asString(obj.version) ?? '';
  if (!version) errors.push('missing required field "version"');
  else if (!VERSION_PATTERN.test(version)) errors.push(`field "version" is not a valid version (got ${JSON.stringify(version)})`);

  const minAppVersion = asString(obj.minAppVersion) ?? DEFAULT_MANIFEST.minAppVersion;
  if (minAppVersion && !VERSION_PATTERN.test(minAppVersion)) {
    errors.push(`field "minAppVersion" is not a valid version (got ${JSON.stringify(minAppVersion)})`);
  }

  const description = asString(obj.description) ?? '';
  if (description.length > 500) warnings.push('field "description" is longer than 500 characters');

  let isDesktopOnly = false;
  if (obj.isDesktopOnly !== undefined) {
    if (typeof obj.isDesktopOnly === 'boolean') isDesktopOnly = obj.isDesktopOnly;
    else errors.push('field "isDesktopOnly" must be true or false');
  }

  for (const key of Object.keys(obj)) {
    if (!['id', 'name', 'version', 'description', 'author', 'minAppVersion', 'isDesktopOnly'].includes(key)) {
      warnings.push(`unknown manifest field "${key}" is ignored`);
    }
  }

  if (errors.length > 0) return { manifest: null, errors, warnings };

  return {
    manifest: {
      id,
      name,
      version,
      description,
      author: asString(obj.author) ?? '',
      minAppVersion,
      isDesktopOnly,
    },
    errors,
    warnings,
  };
}

/** Path of a plugin's directory inside the vault. */
export function pluginDirectory(id: string): string {
  return `.open-obsidian/plugins/${id}`;
}

/** Validate that a path stays inside the plugin directory (no traversal). */
export function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.includes('\0')) return false;
  if (path.startsWith('/') || /^[a-z]:/i.test(path)) return false;
  const segments = path.replace(/\\/g, '/').split('/');
  return segments.every((segment) => segment !== '..' && segment !== '');
}
