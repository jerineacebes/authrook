import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const broad = ['rust', 'cli', 'mail', 'production', 'security', 'smoke'];

// Match both sides of renames. Each file contributes independently to the union.
function checksFor(path) {
  if (/^(docs\/|[^/]+\.md$|deploy\/production\/.*\.md$|packages\/[^/]+\/README\.md$|\.github\/(ISSUE_TEMPLATE\/|PULL_REQUEST_TEMPLATE\.md$))/.test(path)) return [];
  if (/^(src\/admin\/dashboard\/|vite\.config\.mjs$|brand\/)/.test(path)) return ['studio'];
  if (/^packages\/(client|server)\//.test(path)) return ['node'];
  if (/^(packages\/cli\/|scripts\/dev\.mjs$|tests\/(cli|installation|journal)\.mjs$)/.test(path)) return ['cli'];
  if (/^(deploy\/production\/|tests\/production\/)/.test(path)) return ['production'];
  if (/^tests\/mail\//.test(path)) return ['mail'];
  if (/^(compose\.yaml|init\.mjs|tests\/smoke\.mjs)$/.test(path)) return ['smoke'];
  if (/^src\/(mail|templates)\.rs$/.test(path)) return ['rust', 'mail', 'security'];
  if (/^src\/(admin[./]|studio\.rs$|operator\.rs$|monitor\.rs$)/.test(path)) return ['rust', 'production', 'security'];
  if (/^src\/(http[./]|keys[./]|factor\.rs$|policy\.rs$)/.test(path)) return ['rust', 'smoke', 'security'];
  if (/^src\/(error|pages)\.rs$/.test(path)) return ['rust', 'smoke'];
  if (/^(tests\/[^/]+\.test\.mjs|scripts\/(release|publish-npm)\.mjs|\.github\/dependabot\.yml)$/.test(path)) return ['node'];
  // Shared dependencies, schema, build, CI and unrecognized changes.
  return broad;
}

export function selectChecks(paths, full = false) {
  const checks = new Set(full || !paths.length ? broad : paths.flatMap(checksFor));
  if (checks.has('rust')) checks.add('studio');
  if (checks.size) checks.add('node');
  if (['smoke', 'cli', 'production', 'mail', 'security'].some(key => checks.has(key))) checks.add('image');
  return Object.fromEntries([...checks].sort().map(key => [key, true]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const full = process.env.GITHUB_EVENT_NAME !== 'pull_request';
  // GitHub checks out the synthetic merge. Its first parent is the exact base.
  const paths = full ? [] : execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'],
    {encoding:'utf8', maxBuffer:16 * 1024 * 1024}).split('\0').filter(Boolean);
  const checks = JSON.stringify(selectChecks(paths, full));
  console.log('Selected checks (plus packaging):', checks);
  appendFileSync(process.env.GITHUB_OUTPUT, 'checks=' + checks + '\n');
}
