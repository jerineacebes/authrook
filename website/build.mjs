import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const output = fileURLToPath(
  new URL('../dist/website/', import.meta.url),
);
const assets = [
  ...[
    'index.html',
    '404.html',
    'site.css',
    'site.js',
    'rook.png',
    'geist.woff2',
    'geist-license.txt',
    '_headers',
  ].map((file) => 'public/' + file),
  '../brand/authrook-black.svg',
  '../brand/favicon.svg',
  ...['overview', 'users', 'account'].map(
    (view) => '../docs/assets/studio-' + view + '.png',
  ),
];

mkdirSync(output, { recursive: true });
const names = assets.map((path) => path.split('/').at(-1));
if (readdirSync(output).some((file) => !names.includes(file))) {
  throw new Error('Unexpected files in dist/website. Review before deploying.');
}
for (const [index, asset] of assets.entries()) {
  copyFileSync(new URL(asset, import.meta.url), join(output, names[index]));
}
