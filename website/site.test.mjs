import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { output } from './build.mjs';

const read = (file) => readFileSync(join(output, file), 'utf8');
function page(t) {
  const dom = new JSDOM(read('index.html'), {
    url: 'https://authrook.com/',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  dom.window.eval(read('site.js'));
  return dom.window;
}

test('links, local assets and security headers', (t) => {
  const { document } = page(t);
  for (const item of document.querySelectorAll('[src], [href]')) {
    const url = new URL(item.src || item.href);
    if (url.origin !== document.location.origin) {
      assert.ok(
        url.href.startsWith('https://github.com/jerineacebes/authrook'),
      );
    } else if (url.hash) {
      assert.ok(document.querySelector(url.hash));
    } else if (url.pathname !== '/') {
      assert.ok(existsSync(join(output, url.pathname)), url.pathname);
    }
  }
  assert.match(read('_headers'), /frame-ancestors 'none'/);
  assert.match(read('index.html'), /evaluation only/i);
});

test('Studio choices update image, full-size link and accessible state together', (t) => {
  const { document } = page(t);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.click();
    const image = document.querySelector('figure img');
    assert.equal(document.querySelectorAll('[aria-pressed=true]').length, 1);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(image.src, image.parentElement.href);
    assert.ok(image.src.endsWith('/studio-' + button.dataset.view + '.png'));
    assert.ok(existsSync(join(output, new URL(image.src).pathname)));
  }
});

test('copy command and recover when clipboard permission is unavailable', async (t) => {
  const { navigator, document } = page(t);
  const click = () => document.querySelector('.copy').click();
  const status = document.querySelector('[role=status]');
  click();
  assert.match(status.textContent, /Copy manually: npx authrook init/);
  let copied;
  navigator.clipboard = {
    writeText: async (text) => {
      copied = text;
    },
  };
  click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copied, 'npx authrook init');
  assert.equal(status.textContent, 'Command copied');
});
