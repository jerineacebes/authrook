import { mkdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const version = readFileSync('Cargo.toml', 'utf8').match(/^version = "(.+)"$/m)[1];
assert.match(version, /^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$/);
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, 'v' + version);
const out = resolve('dist');
mkdirSync(out, { recursive: true });
for (const dir of ['cli', 'client', 'server']) {
  const cwd = resolve('packages', dir);
  const manifest = JSON.parse(readFileSync(resolve(cwd, 'package.json')));
  assert.equal(manifest.version, version);
  assert.equal(manifest.name, dir === 'cli' ? 'ferrulatch' : '@ferrulatch/' + dir);
  const licenses = ['LICENSE-APACHE', 'LICENSE-MIT'];
  const copies = [];
  try {
    if(dir==='cli') {
      const sdk=resolve(cwd,'local/sdk.mjs');
      copyFileSync('packages/client/index.js',sdk,1);
      copies.push(sdk);
    }
    for (const file of licenses) {
      const dest = resolve(cwd, file);
      copyFileSync(file, dest, 1);
      copies.push(dest);
    }
    execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', out],
      { cwd, stdio: 'inherit' });
  } finally {
    for (const file of copies) rmSync(file);
  }
}
