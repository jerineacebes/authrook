import { parse } from 'parse5';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync('assets.json', 'utf8'));
test('only the verified public site ships', () => {
  const files = readdirSync('site', {recursive:true,withFileTypes:true})
    .filter(entry => !entry.isDirectory())
    .map(entry => join(entry.parentPath, entry.name).replaceAll('\\','/'));
  assert.deepEqual(files.sort(), Object.keys(manifest).sort());
  for (const file of files) {
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), manifest[file], file);
  }
});

test('page contains setup and all referenced assets', () => {
  const html = readFileSync('site/index.html', 'utf8');
  const doc = parse(html);
  const ids = new Set(), links = [];
  function visit(node) {
    for (const attr of node.attrs ?? []) {
      if (attr.name === 'id') ids.add(attr.value);
      if (['href','src','srcset'].includes(attr.name)) links.push(attr.value);
    }
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(doc);
  assert.ok(links.includes('#start'));
  assert.match(html, /npx authrook init/);
  assert.match(html, /evaluation only/i);
  for (const path of links) {
    if (path.startsWith('#')) assert.ok(ids.has(path.slice(1)), path);
    if (path.startsWith('/') && path !== '/') assert.ok(manifest['site'+path], path);
  }
  assert.equal(readFileSync('site/rook.glb').toString('ascii',0,4),'glTF');
});
