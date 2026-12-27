/**
 * The built-in Lava vault.
 *
 * The Markdown files in `vault-data/` are bundled at build time by
 * `scripts/bundle-vault.mjs`. Edits made in the app are stored as overrides in
 * IndexedDB (see `PersistentVault`), so the bundled files stay a clean seed.
 */

import generated from '../vault.generated.json';

export interface SampleFile {
  path: string;
  content: string;
}

export const SAMPLE_VAULT: SampleFile[] = (generated.files as [string, string][]).map(([path, content]) => ({
  path,
  content,
}));

export const SAMPLE_VAULT_NAME = generated.name;
