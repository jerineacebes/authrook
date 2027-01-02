import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { tsImport } from 'tsx/esm/api';
import { build } from './build.mjs';
const { init } = await tsImport('./src/scripts/site.ts', import.meta.url);
const { mode, pose } = await tsImport('./src/animations/pose.ts', import.meta.url);
const output = mkdtempSync(join(tmpdir(), 'authrook-site-'));
after(() => rmSync(output, { recursive: true, force: true }));
await build(output);
const read = (file) => readFileSync(join(output, file), 'utf8');
function page(t, enhance = true) {
  const dom = new JSDOM(read('index.html'), { url: 'https://authrook.com/' });
  t.after(() => dom.window.close());
  if (enhance) init(dom.window.document);
  return dom.window;
}
test('refuses to publish a directory containing other artifacts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'authrook-mixed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.tgz'), 'fixture');
  await assert.rejects(build(dir), /Unexpected build output/);
  assert.equal(existsSync(join(dir, 'index.html')), false);
});
test('static content, links, local assets and page policies', (t) => {
  const { document } = page(t, false);
  assert.equal(document.querySelectorAll('h1').length, 1);
  assert.equal(document.querySelectorAll('main section').length, 7);
  assert.equal(document.querySelector('.hero .primary').hash, '#start');
  assert.equal(document.querySelector('#command').textContent, 'npx authrook init');
  assert.equal(document.querySelectorAll('pre:not([hidden])').length, 2);
  assert.equal(document.querySelectorAll('script:not([src]), style, [style]').length, 0);
  for (const item of document.querySelectorAll('[src], [href]')) {
    const url = new URL(item.src || item.href);
    if (url.origin !== document.location.origin) {
      assert.ok(url.href.startsWith('https://github.com/jerineacebes/authrook'));
    } else if (url.hash) assert.ok(document.querySelector(url.hash));
    else if (url.pathname !== '/') assert.ok(existsSync(join(output, url.pathname)), url.pathname);
  }
  for (const file of ['index.html', '404.html']) {
    assert.match(read(file), /default-src 'none'/);
    assert.match(read(file), /name="referrer" content="no-referrer"/);
    assert.match(read(file), /connect-src 'self'/);
  }
  assert.match(read('index.html'), /evaluation only/i);
});
test('Studio controls keep synthetic image, accessible state and full-size link together', (t) => {
  const { document } = page(t);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.click();
    const image = document.querySelector('figure img');
    assert.equal(document.querySelectorAll('[data-view][aria-pressed=true]').length, 1);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(image.src, image.parentElement.href);
    assert.equal(image.alt, button.dataset.alt);
    assert.ok(image.src.endsWith('/studio-' + button.dataset.view + '.png'));
    assert.ok(existsSync(join(output, new URL(image.src).pathname)));
  }
});
test('copy the selected SDK example and recover from denied clipboard access', async (t) => {
  const { navigator, document } = page(t);
  let copied;
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      async writeText() {
        throw Error('denied');
      },
    },
  });
  const copy = document.querySelector('#start .copy');
  const status = document.querySelector('#start [role=status]');
  copy.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(status.textContent, /Copy manually: npx authrook init/);
  navigator.clipboard.writeText = async (text) => {
    copied = text;
  };
  copy.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(copied, 'npx authrook init');
  assert.equal(status.textContent, 'Command copied');
  for (const button of document.querySelectorAll('[data-code]')) {
    button.click();
    document.querySelector('.terminal .copy').click();
    assert.equal(document.querySelector('pre:not([hidden])').id, button.dataset.code);
    assert.equal(copied, document.querySelector('pre:not([hidden])').textContent);
  }
});
test('motion follows the system until overridden and keeps the current anchor', (t) => {
  const win = page(t, false);
  let change;
  const mq = {
    matches: true,
    addEventListener(_, fn) {
      change = fn;
    },
  };
  win.matchMedia = () => mq;
  win.location.hash = 'start';
  init(win.document);
  const button = win.document.querySelector('#motion');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  mq.matches = false;
  change();
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  button.click();
  change();
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(win.location.hash, '#start');
  assert.equal(mode(true, true, true), 'light');
  assert.equal(mode(true, false, false), 'idle');
  assert.equal(mode(false, false, true), 'still');
  assert.equal(mode(true, false, true), 'scene');
  assert.equal(pose(-1).lift, 0);
  assert.equal(pose(1).lift, 1);
  assert.ok(pose(0.5).lift > 0 && pose(0.5).lift < 1);
});
test('model is self contained, articulated and within the scene budget', (t) => {
  const bytes = readFileSync(join(output, 'rook.glb'));
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  for (const name of [
    'Base',
    'Core',
    'SessionBand',
    'FactorRing',
    'IdentityRing',
    'Shell',
    'Crown',
  ]) {
    assert.ok(Number.isFinite(gltf.nodes.find((n) => n.name === name)?.extras.lift), name);
  }
  assert.ok(!gltf.buffers.some((b) => b.uri) && !gltf.images?.some((i) => i.uri));
  const triangles = gltf.meshes
    .flatMap((m) => m.primitives)
    .reduce((n, p) => n + gltf.accessors[p.indices].count / 3, 0);
  assert.ok(triangles <= 100000);
  const bundles = readdirSync(join(output, '_astro'));
  const zip = (file) => gzipSync(readFileSync(join(output, file))).length;
  const sum = (filter) => bundles.filter(filter).reduce((n, file) => n + zip('_astro/' + file), 0);
  const scripts = sum((file) => file.startsWith('index.') && file.endsWith('.js'));
  assert.ok(scripts > 0 && scripts < 100 * 1024);
  const base =
    zip('index.html') +
    scripts +
    sum((f) => f.endsWith('.css')) +
    ['geist.woff2', 'favicon.svg', 'authrook-black.svg', 'exploded.webp'].reduce(
      (n, file) => n + readFileSync(join(output, file)).length,
      0,
    );
  const mobile = base + readFileSync(join(output, 'portrait.webp')).length;
  const desktop = mobile + readFileSync(join(output, 'orbital.webp')).length;
  const deferred = bytes.length + sum((f) => !f.startsWith('index.'));
  t.diagnostic(JSON.stringify({ triangles, mobile, desktop, deferred, scripts }));
  assert.ok(mobile <= 600 * 1024 && desktop <= 900 * 1024 && deferred <= 4 * 1024 * 1024);
});

test('a late scene is released after motion stops, and errors keep setup accessible', async (t) => {
  const win = page(t, false);
  win.matchMedia = () => ({ matches: false, addEventListener() {} });
  win.document.querySelector('#journey').getBoundingClientRect = () => ({ bottom: 200 });
  let complete,
    aborted,
    disposed = false,
    attempts = 0;
  init(win.document, async () => ({
    mount: async (_, signal) => {
      if (++attempts > 1) throw Error('model missing');
      aborted = signal;
      return new Promise((resolve) => {
        complete = () =>
          resolve(() => {
            disposed = true;
          });
      });
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  const toggle = win.document.querySelector('#motion');
  toggle.click();
  assert.equal(aborted.aborted, true);
  complete();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disposed, true);
  toggle.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(win.document.querySelector('#journey').classList.contains('live'), false);
  assert.equal(win.document.querySelector('.hero .primary').hash, '#start');
});

test('serve the static build over local HTTP with the proposed VPS headers', async (t) => {
  const { preview } = await import('vite');
  const headers = Object.fromEntries(
    readFileSync(new URL('./response-headers.txt', import.meta.url), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(': ')),
  );
  const server = await preview({
    configFile: false,
    appType: 'mpa',
    build: { outDir: output },
    preview: { host: '127.0.0.1', port: 0, headers },
  });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const paths = [
    '/',
    '/404.html',
    '/portrait.webp',
    '/orbital.webp',
    '/exploded.webp',
    '/geist.woff2',
    '/rook.glb',
    ...readdirSync(join(output, '_astro')).map((name) => '/_astro/' + name),
  ];
  for (const path of paths) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.equal(
      response.headers.get('content-security-policy'),
      headers['Content-Security-Policy'],
    );
    const mime = path.endsWith('.js')
      ? 'javascript'
      : path.endsWith('.css')
        ? 'text/css'
        : path.endsWith('.glb')
          ? 'model/gltf-binary'
          : path.endsWith('.webp')
            ? 'image/webp'
            : path.endsWith('woff2')
              ? 'font/woff2'
              : 'text/html';
    assert.ok(
      response.headers.get('content-type')?.includes(mime),
      path + ' ' + response.headers.get('content-type'),
    );
    await response.arrayBuffer();
  }
  assert.equal((await fetch(origin + '/missing-route')).status, 404);
});
