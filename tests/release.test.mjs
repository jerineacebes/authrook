import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {bump,compare,mergedPull,nextVersion,parse,stamp} from '../scripts/release.mjs';
import {pending} from '../scripts/publish-npm.mjs';

test('only the exact merge into main is eligible',()=>{
  const repo='jerineacebes/authrook';
  const pr={base:{ref:'main',repo:{full_name:repo}},merge_commit_sha:'abc',merged_at:'2026-01-01'};
  assert.equal(mergedPull([pr],repo,'abc'),pr);
  assert.equal(mergedPull([],repo,'abc'),undefined);
  assert.equal(mergedPull([pr],repo,'other'),undefined);
  assert.equal(mergedPull([pr],'another/repo','abc'),undefined);
  assert.equal(mergedPull([{...pr,merged_at:null}],repo,'abc'),undefined);
  assert.equal(mergedPull([{...pr,base:{...pr.base,ref:'dev'}}],repo,'abc'),undefined);
});

test('conventional PR titles classify new series and skip maintenance',()=>{
  for(const name of ['docs','ci','test','chore','style']) assert.equal(bump(name+'(api): update'),null);
  for(const name of ['fix','perf','build','refactor']) assert.equal(bump(name+': improve'), 'patch');
  assert.equal(bump('Add feature'),'patch');
  assert.equal(bump('feat(api): add'),'minor');
  assert.equal(bump('feat!: change'),'major');
  assert.equal(bump('fix(ui)!: change'),'major');
});

test('numeric alpha ordering and explicit promotion',()=>{
  const sorted=['1.1.0','1.0.0-alpha.10','1.0.0','1.0.0-alpha.9'].sort(compare);
  assert.deepEqual(sorted,['1.0.0-alpha.9','1.0.0-alpha.10','1.0.0','1.1.0']);
  assert.equal(nextVersion('0.2.0-alpha.1','minor'),'0.2.0-alpha.2');
  assert.equal(nextVersion('0.2.0-alpha.9','patch'),'0.2.0-alpha.10');
  assert.equal(nextVersion('0.2.0-alpha.10','stable'),'0.2.0');
  assert.equal(nextVersion('1.2.3','major'),'2.0.0-alpha.1');
  assert.equal(nextVersion('1.2.3','minor'),'1.3.0-alpha.1');
  assert.equal(nextVersion('1.2.3','patch'),'1.2.4-alpha.1');
  assert.throws(()=>nextVersion('1.0.0','stable'));
  for(const v of ['1.0','v1.0.0','1.0.0-rc.2','1.0.0-alpha.01','1.0.0; echo bad']) assert.throws(()=>parse(v));
});

test('stamp all packages and both lockfiles and retain release history',t=>{
  const root=mkdtempSync(join(tmpdir(),'authrook-version-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const folders=['packages/cli','packages/client','packages/server'];
  for(const dir of [...folders,'docs']) mkdirSync(join(root,dir),{recursive:true});
  for(const file of ['Cargo.toml','Cargo.lock','package-lock.json','README.md','docs/install.md','CHANGELOG.md',
    ...folders.map(dir=>dir+'/package.json')]) copyFileSync(file,join(root,file));
  const read=file=>readFileSync(join(root,file),'utf8');
  stamp(root,'1.2.3-alpha.4','Example PR');
  stamp(root,'1.2.3','Promoted',read('CHANGELOG.md'));
  for(const file of ['Cargo.toml','Cargo.lock']) assert.match(read(file),/name = "authrook"\r?\nversion = "1\.2\.3"/);
  const lock=JSON.parse(read('package-lock.json'));
  for(const dir of folders) {
    assert.equal(lock.packages[dir].version,'1.2.3');
    assert.equal(JSON.parse(read(dir+'/package.json')).version,'1.2.3');
  }
  assert.match(read('CHANGELOG.md'),/Promoted[^]*Example PR/);
});

test('npm retries skip matching tarballs and reject mismatches or downgrades',()=>{
  const version='1.2.3-alpha.4';
  const meta={'dist-tags':{next:version},versions:{}};
  assert(pending(meta,version,'next','hash'));
  meta.versions[version]={dist:{integrity:'hash'}};
  assert.equal(pending(meta,version,'next','hash'),false);
  assert.throws(()=>pending(meta,version,'next','different'));
  meta['dist-tags'].next='1.2.3-alpha.5';
  assert.throws(()=>pending(meta,version,'next','hash'));
});
