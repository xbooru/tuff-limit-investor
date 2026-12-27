/**
 * Integrity pins for extensions installed from the official catalog.
 *
 * The live catalog is only a discovery document: it is not allowed to choose
 * arbitrary code. The exact id + version + zip URL + byte size + SHA-256 tuple
 * is pinned here, inside the shipped Core. Editing catalog.json (or replacing a
 * zip on the CDN) therefore cannot install different bytes. Updating a plugin
 * requires a new Core build with an updated pin.
 *
 * Honest limitation: an attacker who can replace the Core JS itself on GitHub
 * Pages can remove these checks. That needs a signed native shell / pinned key
 * (APK), which is a separate product decision.
 */

export interface PinnedPluginArtifact {
  version: string;
  zip: string;
  size: number;
  sha256: string;
}

export interface CatalogArtifactEntry {
  id: string;
  version?: string;
  zip?: string;
  sha256?: string;
  size?: number;
}

export type CatalogArtifactCheck =
  | { ok: true; url: string; pin: PinnedPluginArtifact }
  | { ok: false; reason: string };

export type PinnedCatalog = Readonly<Record<string, readonly PinnedPluginArtifact[]>>;

/**
 * Current reviewed free plugins. An id may keep two adjacent versions for a
 * release window, so a Core update and a CDN-cached catalog can coexist.
 * Updated only together with a Core release.
 */
export const PINNED_CATALOG_PLUGINS: PinnedCatalog = Object.freeze({
  'lava-graph': [{
    version: '1.7.2',
    zip: './plugins/lava-graph.zip',
    size: 12817,
    sha256: '78b231b85ab24f1bece94f6f1794d970c17b3856fa8e045f5f07e5a82aca6ffb',
  }],
  'lava-shift': [{
    version: '1.0.1',
    zip: './plugins/lava-shift.zip',
    size: 16251,
    sha256: '9861d8f9389f0203adeef85460f8cd641c245b74752bda4a69962dd98cba824e',
  }],
  'lava-reader': [{
    version: '1.0.2',
    zip: './plugins/lava-reader.zip',
    size: 9154,
    sha256: 'c008b7f0c45d6a49358e777e6ba9cc0a72d1a19f98f92af51dbc545c19e7571b',
  }],
  'lava-vibe': [{
    version: '1.0.3',
    zip: './plugins/lava-vibe.zip',
    size: 4742,
    sha256: '79f26b605d30c765ab9a3993f1ee6e18adb767d3e72686f1f1d6ff2acf860288',
  }],
  'lava-iconize': [{
    version: '2.1.0',
    zip: './plugins/lava-iconize.zip',
    size: 70705,
    sha256: '51b7494a447673463c547498cad17b3bf4f7a02e09f876eccf4df99902a195a9',
  }],
});

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', owned);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The only URL shape allowed for a catalog archive: same origin as the app and
 * inside its plugins/ directory. Cross-origin URLs, credentials, other schemes
 * and paths outside plugins/ are rejected before any network request.
 */
export function resolveCatalogZipUrl(zip: string, baseUri: string): string | null {
  if (typeof zip !== 'string' || zip.trim() === '') return null;
  try {
    const base = new URL(baseUri);
    const url = new URL(zip, base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.origin !== base.origin) return null;
    if (url.username || url.password) return null;
    const pluginsRoot = new URL('./plugins/', base).pathname;
    if (!url.pathname.startsWith(pluginsRoot)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Check catalog metadata against a pin before downloading a single byte. */
export function verifyCatalogArtifactMetadata(
  entry: CatalogArtifactEntry,
  baseUri: string,
  pins: PinnedCatalog = PINNED_CATALOG_PLUGINS,
): CatalogArtifactCheck {
  const candidates = pins[entry.id];
  if (!candidates || candidates.length === 0) return { ok: false, reason: 'плагин не входит в закреплённый список ядра' };
  if (typeof entry.version !== 'string' || entry.version === '') {
    return { ok: false, reason: 'в каталоге не указана версия плагина' };
  }
  const pin = candidates.find((candidate) => candidate.version === entry.version);
  if (!pin) return { ok: false, reason: 'версия не совпадает с закреплённой в ядре' };
  if (typeof entry.sha256 !== 'string' || entry.sha256.trim().toLowerCase() !== pin.sha256) {
    return { ok: false, reason: 'sha256 в каталоге не совпадает с закреплённым в ядре' };
  }
  if (!Number.isSafeInteger(entry.size) || entry.size !== pin.size) {
    return { ok: false, reason: 'размер архива в каталоге не совпадает с закреплённым в ядре' };
  }
  const url = resolveCatalogZipUrl(entry.zip ?? '', baseUri);
  if (!url) return { ok: false, reason: 'ссылка на архив должна вести в plugins/ на том же origin' };
  let pinnedUrl: string;
  try {
    pinnedUrl = new URL(pin.zip, baseUri).toString();
  } catch {
    return { ok: false, reason: 'не удалось разобрать закреплённую ссылку на архив' };
  }
  if (url !== pinnedUrl) return { ok: false, reason: 'ссылка на архив не совпадает с закреплённой в ядре' };
  return { ok: true, url, pin };
}

/** Verify downloaded bytes against the pinned size and SHA-256 digest. */
export async function verifyCatalogArtifactBytes(
  entry: CatalogArtifactEntry,
  bytes: Uint8Array,
  baseUri: string,
  pins: PinnedCatalog = PINNED_CATALOG_PLUGINS,
): Promise<CatalogArtifactCheck> {
  const metadata = verifyCatalogArtifactMetadata(entry, baseUri, pins);
  if (!metadata.ok) return metadata;
  if (bytes.byteLength !== metadata.pin.size) {
    return { ok: false, reason: 'размер скачанного архива не совпадает с закреплённым в ядре' };
  }
  const digest = await sha256Hex(bytes);
  if (digest !== metadata.pin.sha256) {
    return { ok: false, reason: 'SHA-256 скачанного архива не совпадает с закреплённым в ядре' };
  }
  return metadata;
}

/**
 * Read a fetch body while enforcing the pinned maximum size. This rejects an
 * oversized response before it is buffered completely in memory.
 */
export async function readResponseBytesLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      await response.body?.cancel();
    } catch {
      // The body may already be closed; the size rejection below still holds.
    }
    throw new Error('архив больше закреплённого размера');
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new Error('архив больше закреплённого размера');
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation errors; the rejection below is what matters.
      }
      throw new Error('архив больше закреплённого размера');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
