import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

const manifest = JSON.parse(readFileSync('assets.json', 'utf8'));
mkdirSync('dist', { recursive: true });
for (const entry of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  const path = relative('dist', join(entry.parentPath, entry.name)).split(sep).join('/');
  if (entry.isDirectory() && path === '_astro') continue;
  if (!entry.isFile() || !Object.hasOwn(manifest, 'site/' + path)) {
    throw Error('Unexpected output file');
  }
}
for (const [name, expected] of Object.entries(manifest)) {
  if (!/^site\/(?:_astro\/)?[\w-][\w.-]*$/.test(name)) throw Error('Unexpected asset path');
  const data = readFileSync(name);
  if (createHash('sha256').update(data).digest('hex') !== expected) throw Error('Bad asset');
  const target = join('dist', name.slice(5));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
}
