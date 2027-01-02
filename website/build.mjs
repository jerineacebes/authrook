import { build as astroBuild } from 'astro';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('./', import.meta.url);
const files = new Set([
  'index.html',
  '404.html',
  'favicon.svg',
  'authrook-black.svg',
  'geist.woff2',
  'geist-license.txt',
  'orbital.webp',
  'portrait.webp',
  'exploded.webp',
  'rook.glb',
  'studio-overview.png',
  'studio-users.png',
  'studio-account.png',
]);

function validate(dir, generated = false) {
  if (lstatSync(dir).isSymbolicLink()) throw Error('Unexpected build output symlink');
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!generated && entry.name === '_astro' && entry.isDirectory()) {
      validate(join(dir, entry.name), true);
      continue;
    }
    const allowed = generated
      ? /^[\w.-]+\.[\w-]{8}\.(js|css)$/.test(entry.name)
      : files.has(entry.name);
    if (!allowed || !entry.isFile())
      throw Error(
        'Unexpected build output: ' + entry.name + '. Use a clean checkout for VPS builds.',
      );
  }
}

export async function build(output) {
  mkdirSync(output, { recursive: true });
  validate(output);
  const stage = mkdtempSync(join(tmpdir(), 'authrook-astro-'));
  try {
    await astroBuild({ root: fileURLToPath(root), outDir: stage, logLevel: 'error' });
    validate(stage);
    for (const file of files) if (!existsSync(join(stage, file))) throw Error('Missing ' + file);
    validate(output);
    cpSync(stage, output, { recursive: true });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build(
    fileURLToPath(
      new URL(process.argv.includes('--vps') ? '../dist/' : '../dist/authrook-site/', root),
    ),
  );
}
