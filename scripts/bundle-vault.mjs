// Собирает стартовое хранилище Lava из Markdown-файлов vault-data/ в один JSON.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const vaultDir = join(root, 'vault-data');
const outFile = join(root, 'src', 'vault.generated.json');

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

const files = await Promise.all(
  (await walk(vaultDir)).map(async (full) => {
    const path = relative(vaultDir, full).split(sep).join('/');
    const content = await readFile(full, 'utf8');
    return [path, content];
  }),
);
files.sort(([a], [b]) => a.localeCompare(b, 'ru'));

await writeFile(outFile, `${JSON.stringify({ name: 'Мои записи', files })}\n`, 'utf8');

const mdCount = files.filter(([path]) => path.toLowerCase().endsWith('.md')).length;
const chars = files.reduce((sum, [, content]) => sum + content.length, 0);
console.log(`Lava: bundled ${files.length} files (${mdCount} Markdown, ${chars} chars) -> src/vault.generated.json`);
