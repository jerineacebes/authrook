import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectChecks } from '../scripts/ci-checks.mjs';

test('small PRs avoid databases, containers and unrelated builds', () => {
  assert.deepEqual(selectChecks(['docs/local.md', 'README.md']), {});
  assert.deepEqual(selectChecks(['packages/client/index.js', 'packages/server/index.js']), {node:true});
  assert.deepEqual(selectChecks(['src/admin/dashboard/main.tsx']), {node:true, studio:true});
});

test('combine changed areas and include prerequisites for each rehearsal', () => {
  for (const [path, key] of [['packages/cli/bin.js','cli'], ['tests/mail/run.mjs','mail'],
    ['deploy/production/grants.sql','production'], ['compose.yaml','smoke']]) {
    assert.deepEqual(selectChecks([path]), {node:true, image:true, [key]:true});
  }
  const mixed = selectChecks(['src/http/mfa.rs','docs/local.md','src/mail.rs']);
  assert.deepEqual(mixed, {node:true, studio:true, rust:true, mail:true, smoke:true, image:true, security:true});
  assert.ok(selectChecks(['src/admin/management.rs']).production);
});

test('shared and unknown changes get all PR checks, even alongside docs', () => {
  const all = selectChecks(['README.md'], true);
  assert.deepEqual(all, {node:true, studio:true, rust:true, cli:true, production:true,
    mail:true, smoke:true, image:true, security:true});
  for (const path of ['migrations/0015.sql', 'Cargo.lock', 'package-lock.json', 'Dockerfile',
    '.github/workflows/ci.yml', 'scripts/ci-checks.mjs', 'unknown']) {
    assert.deepEqual(selectChecks(['README.md', path]), all);
  }
  assert.deepEqual(selectChecks([]), all);
});

test('full verification stays on the weekly schedule and the release gate', () => {
  const ci = readFileSync('.github/workflows/ci.yml','utf8').replaceAll('\r\n','\n');
  assert.doesNotMatch(ci, /^  push:/m);
  for (const trigger of ['pull_request', 'schedule', 'workflow_call']) assert.ok(ci.includes('  '+trigger+':'));
  for (const command of ['qualify', 'evidence']) {
    assert.ok(ci.includes("if: github.event_name != 'pull_request'\n        run: npm run " + command));
  }
  const publish = readFileSync('.github/workflows/release.yml','utf8');
  assert.match(publish, /uses: \.\/.github\/workflows\/ci\.yml/);
  assert.match(publish, /needs\.verify\.result == 'success'/);
});
