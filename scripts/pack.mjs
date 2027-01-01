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
  assert.equal(manifest.name, dir === 'cli' ? 'authrook' : '@authrook/' + dir);
  const licenses = ['LICENSE-APACHE', 'LICENSE-MIT'];
  const copies = [];
  try {
    if(dir==='cli') {
      const sdk=resolve(cwd,'local/sdk.mjs');
      copyFileSync('packages/client/index.js',sdk,1);
      copies.push(sdk);
      for(const name of ['authrook-black.svg','favicon.svg']) {
        const dest=resolve(cwd,'local',name);
        copyFileSync(resolve('brand',name),dest,1);
        copies.push(dest);
      }
    }
    for (const file of licenses) {
      const dest = resolve(cwd, file);
      copyFileSync(file, dest, 1);
      copies.push(dest);
    }
    execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', out],
      { cwd, stdio: 'inherit' });
    const archive=resolve(out,manifest.name.replace(/^@/,'').replace('/','-')+'-'+version+'.tgz');
    const entries=execFileSync('tar',['-tzf',archive],{encoding:'utf8'});
    assert.doesNotMatch(entries,/\/(?:\.authrook|\.env)(?:\/|$)/m);
  } finally {
    for (const file of copies) rmSync(file);
  }
}

// Ship an explicit list. Never archive a working deployment, local overrides,
// secrets, or an entire checkout. Preserve paths used by the runbooks.
const deployment=[
  'compose.yaml','studio.yaml','nginx.conf','studio.conf','check-pages.mjs',
  'bootstrap.sql','grants.sql','admin-role.sql','operator-role.sql','rotation-role.sql','worker-role.sql',
  'README.md','QUALIFICATION.md','STUDIO.md','MANAGEMENT.md','POLICIES.md','MAIL.md','ACCOUNTS.md','KEY_ROTATION.md',
].map(file=>'deploy/production/'+file);
const archive=resolve(out,'authrook-deployment-'+version+'.tgz');
const migrations=['auth','factor_keys','mail_outbox','mfa_grants','headless','account_lifecycle',
  'policies','studio','management','overview','email_settings','monitoring','dashboard']
  .map((name,i)=>'migrations/'+String(i+1).padStart(4,'0')+'_'+name+'.sql');
const files=['brand/authrook-black.svg','brand/authrook-white.svg','LICENSE-APACHE','LICENSE-MIT','PRODUCTION_READINESS.md','README.md','SECURITY.md',
  'CHANGELOG.md','ROADMAP.md','docs/local.md','docs/reference.md','docs/install.md',
  'docs/assets/studio-overview.png','docs/assets/studio-users.png','docs/assets/studio-account.png',
  'CONTRIBUTING.md','RELEASING.md','scripts/check-image.mjs','packages/cli/README.md','packages/client/README.md','packages/server/README.md',...deployment,...migrations];
execFileSync('tar',['-czf',archive,...files]);
const entries=execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).trim().split(/\r?\n/);
assert.deepEqual(entries.sort(),files.sort());
console.log('Packed '+archive);
