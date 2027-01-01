import test from 'node:test';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {isMajor,bump,compare,mergedPull,nextVersion,parse,stamp} from '../scripts/release.mjs';
import {archivePath,pending} from '../scripts/publish-npm.mjs';

test('npm receives explicit local tarball paths for every package',()=>{
  assert.equal(archivePath('@authrook/client','0.2.0'),'./dist/authrook-client-0.2.0.tgz');
  assert.equal(archivePath('@authrook/server','0.2.0'),'./dist/authrook-server-0.2.0.tgz');
  assert.equal(archivePath('authrook','0.2.0'),'./dist/authrook-0.2.0.tgz');
});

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

test('conventional PR titles classify release increments and skip maintenance',()=>{
  for(const name of ['docs','ci','test','chore','style']) assert.equal(bump(name+'(api): update'),null);
  for(const name of ['fix','perf','build','refactor']) assert.equal(bump(name+': improve'), 'patch');
  assert.equal(bump('Add feature'),'patch');
  assert.equal(bump('feat(api): add'),'minor');
  assert.equal(bump('feat!: change'),'major');
  assert.equal(bump('fix(ui)!: change'),'major');
});

test('regular releases start at 0.2.0 and ignore historical prereleases',()=>{
  assert.equal(nextVersion(undefined,'minor'),'0.2.0');
  assert.equal(nextVersion(undefined,'major'),'0.2.0');
  assert.equal(nextVersion('0.2.0','patch'),'0.2.1');
  assert.equal(nextVersion('0.2.1','minor'),'0.3.0');
  assert.equal(nextVersion('0.3.1','major'),'0.4.0');
  assert.equal(nextVersion('1.2.3','major'),'2.0.0');
  assert.equal(nextVersion('1.2.3','minor'),'1.3.0');
  assert.equal(nextVersion('1.2.3','patch'),'1.2.4');
  assert(compare('1.2.10','1.2.9')>0);
  for(const v of ['1.0','v1.0.0','1.0.0-rc.2','0.2.0-alpha.1','1.0.0; echo bad']) assert.throws(()=>parse(v));
});

test('only major milestones require full qualification and approval',()=>{
  assert.equal(nextVersion('0.2.0','first-major'),'1.0.0');
  assert.throws(()=>nextVersion(undefined,'first-major'));
  assert.throws(()=>nextVersion('1.2.0','first-major'));
  for(const v of ['1.0.0','2.0.0','10.0.0']) assert(isMajor(v));
  for(const v of ['0.2.0','1.0.1','2.1.0','2.1.1']) assert(!isMajor(v));
});

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'authrook-version-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const folders=['packages/cli','packages/client','packages/server'];
  for(const dir of [...folders,'docs']) mkdirSync(join(root,dir),{recursive:true});
  for(const file of ['Cargo.toml','Cargo.lock','package-lock.json','README.md','docs/install.md','CHANGELOG.md',
    ...folders.map(dir=>dir+'/package.json')]) copyFileSync(file,join(root,file));
  return {root,folders,read:file=>readFileSync(join(root,file),'utf8')};
}

test('stamp all packages and both lockfiles and retain release history',t=>{
  const {root,folders,read}=fixture(t);
  stamp(root,'1.2.2','Example PR');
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
  const version='0.2.0';
  const meta={'dist-tags':{latest:'0.2.0-alpha.1'},versions:{}};
  assert(pending(meta,version,'hash'));
  assert.throws(()=>pending(meta,'0.1.9','hash'));
  assert.throws(()=>pending(meta,'0.2.0-alpha.3','hash'));
  meta['dist-tags'].latest=version;
  meta.versions[version]={dist:{integrity:'hash'}};
  assert.equal(pending(meta,version,'hash'),false);
  assert.throws(()=>pending(meta,version,'different'));
  meta['dist-tags'].latest='0.2.1';
  assert.throws(()=>pending(meta,version,'hash'));
});

test('merged PRs, first major approval and a blocked follow-up in an isolated repository',t=>{
  const {root,read}=fixture(t);
  const env={...process.env,GITHUB_WORKSPACE:root,GITHUB_REPOSITORY:'jerineacebes/authrook'};
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:root,env,encoding:'utf8',stdio:'pipe'}).trim();
  const git=(...args)=>run('git',...args);
  mkdirSync(join(root,'scripts'));
  copyFileSync('scripts/release.mjs',join(root,'scripts/release.mjs'));
  git('init','-q','-b','main');
  git('config','user.name','Release fixture');
  git('config','user.email','fixture@example.test');
  git('config','commit.gpgsign','false');
  git('config','tag.gpgsign','false');
  git('add','.');
  git('commit','-qm','fixture');
  git('tag','v0.2.0-alpha.1');
  const simulate=(title,version,major,approved=true)=>{
    git('switch','-q','main');
    if(title) git('commit','--allow-empty','-qm',title);
    env.GITHUB_SHA=git('rev-parse','HEAD');
    env.GITHUB_REF='refs/heads/main';
    env.GITHUB_EVENT_NAME=title?'push':'workflow_dispatch';
    env.GITHUB_OUTPUT=join(root,'.git','prepare-'+version);
    git('update-ref','refs/remotes/origin/main',env.GITHUB_SHA);
    git('switch','-q','--detach');
    const pr={merged_at:'date',merge_commit_sha:env.GITHUB_SHA,number:10,title,
      base:{ref:'main',repo:{full_name:env.GITHUB_REPOSITORY}}};
    const release={tag_name:'v1.0.0',draft:!approved,prerelease:false};
    const prepare=()=>run(process.execPath,'--input-type=module','-e',
      "import {prepare} from './scripts/release.mjs'; await prepare(path=>path.includes('/pulls')?"+
      JSON.stringify([pr])+":"+JSON.stringify(release)+");");
    if(!approved) {
      assert.throws(prepare,error=>error.stderr.includes('pending major release'));
      return;
    }
    prepare();
    assert.equal(read('.git/prepare-'+version),'major='+major+'\ntag=v'+version+'\ncreate=true\n');
    git('commit','-qam','stamp');
    git('tag','v'+version);
    env.GITHUB_REF_NAME='v'+version;
    env.GITHUB_REF='refs/tags/v'+version;
    env.GITHUB_SHA=git('rev-parse','HEAD');
    env.GITHUB_OUTPUT=join(root,'.git','plan-'+version);
    run(process.execPath,'scripts/release.mjs','plan');
    assert.equal(read('.git/plan-'+version),'major='+major+'\n');
    run(process.execPath,'scripts/release.mjs','guard');
  };
  simulate('feat: first regular release','0.2.0',false);
  simulate('fix: update','0.2.1',false);
  simulate('feat!: incompatible','0.3.0',false);
  simulate(null,'1.0.0',true);
  simulate('fix: blocked','1.0.1',false,false);
  simulate('fix: approved','1.0.1',false);
  simulate('feat!: next major','2.0.0',true);
});
