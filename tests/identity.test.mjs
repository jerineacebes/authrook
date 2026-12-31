import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createAuth } from '@authrook/server';
import { checkPages, config, update, validate } from '../packages/cli/project.js';

function project(t) {
  const cwd=mkdtempSync(join(tmpdir(),'identity-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const cli=(...args)=>spawnSync(process.execPath,[resolve('packages/cli/bin.js'),...args],{cwd,encoding:'utf8'});
  assert.equal(cli('init').status,0);
  const path=file=>join(cwd,'.authrook',file);
  const read=file=>readFileSync(path(file),'utf8');
  return {cwd,path,read,cli};
}

test('root installer pins the project and refuses to replace credentials',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'root-install-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  writeFileSync(join(cwd,'init.mjs'),readFileSync('init.mjs'));
  const run=(...args)=>spawnSync(process.execPath,['init.mjs',...args],{cwd,encoding:'utf8',
    env:{...process.env,COMPOSE_PROJECT_NAME:'original-project'}});
  const file=join(cwd,'.env');
  assert.equal(run().status,0);
  const initial=readFileSync(file,'utf8');
  assert.ok(initial.startsWith('COMPOSE_PROJECT_NAME=original-project\n'));
  assert.notEqual(run().status,0);
  assert.match(run('--pin-project','other-project').stderr,/Conflicting/);
  assert.ok(readFileSync(file,'utf8')===initial);
});

test('update preserves comments and preflight verifies configured alternate routes',async t=>{
  const {read}=project(t);
  const settings=read('.env');
  const comment='# '+settings.match(/^AUTHROOK_IMAGE=.*$/m)[0]+'\n';
  const next=update(comment+settings,{AUTHROOK_IMAGE:'example:v2'});
  assert.ok(next.startsWith(comment));
  const c=validate(config(next+'AUTHROOK_VERIFY_ALTERNATES=/old,/older\nAUTHROOK_RESET_ALTERNATES=\n'));
  assert.equal(c.AUTHROOK_IMAGE,'example:v2');
  const paths=[];
  t.mock.method(globalThis,'fetch',async url=>{
    paths.push(new URL(url).pathname);
    return new Response('',{headers:{'content-type':'text/html'}});
  });
  await checkPages(c);
  assert.deepEqual(paths,['/verify-email','/reset-password','/old','/older']);
});

test('fresh settings have one identity and protect file keys and the operation lock',t=>{
  const {read,path,cli}=project(t);
  const original=read('.env');
  const initial=validate(config(original));
  assert.match(initial.COMPOSE_PROJECT_NAME,/^authrook-[a-f0-9]{16}$/);
  assert.match(initial.AUTHROOK_IMAGE,/^ghcr\.io\/jerineacebes\/authrook:/);
  assert.doesNotMatch(original,/PROFILE/);
  assert.notEqual(cli('start','--profile','other').status,0);
  const secretFile=path('key');
  writeFileSync(secretFile,initial.AUTHROOK_KEY+'\r\n');
  const file=original.replace(/^AUTHROOK_KEY=.*$/m,()=>'AUTHROOK_KEY_FILE='+secretFile);
  assert.ok(validate(config(file)).AUTHROOK_KEY===initial.AUTHROOK_KEY);
  assert.throws(()=>config(file+'AUTHROOK_KEY=private_marker\n'),e=>/exactly one/.test(e.message) && !e.message.includes('private_marker'));
  assert.throws(()=>config(original+'AUTHROOK_ENV=invalid\n'),/production/);
  assert.throws(()=>config(original.replace(initial.COMPOSE_PROJECT_NAME,'authrook-../bad')),/project/);
  writeFileSync(path('operation.lock'),'owned');
  assert.match(cli('start').stderr,/Another operation/);
  assert.equal(read('operation.lock'),'owned');
  assert.ok(original===read('.env'));
});

test('an incomplete installation cannot trigger fresh initialization',t=>{
  const {path,cli}=project(t);
  rmSync(path('.env'));
  for(const args of [['init'],['start','--studio'],['preflight'],['upgrade'],['rollback']])
    assert.match(cli(...args).stderr,/Incomplete project/);
  for(const f of ['.env','operation.lock']) assert.ok(!existsSync(path(f)));
});

for(const secure of [false,true]) test('SDK forwards only the AuthRook user cookie, secure '+secure,async()=>{
  const selected=(secure?'__Host-':'')+'authrook='+'x'.repeat(43);
  const sent=[];
  const auth=createAuth({url:'https://service.example.test',secure,fetch:async(_,opts)=>{
    sent.push(opts.headers.cookie);
    return new Response(null,{status:401});
  }});
  for(const cookie of [selected+'; '+selected,selected+', '+selected,selected.slice(1),'__Host-authrook-admin='+'x'.repeat(43)])
    assert.equal(await auth.getUser({headers:{cookie}}),null);
  assert.equal(sent.length,0);
  assert.equal(await auth.getUser({headers:{cookie:'theme=dark; '+selected}}),null);
  assert.deepEqual(sent,[selected]);
});

// A child process gives each test a real project directory without changing the
// test runner's working directory or touching a developer's local project.
test('restart replays each interrupted upgrade and rollback write under the project lock',t=>{
  const {cwd}=project(t);
  const child=spawnSync(process.execPath,[resolve('tests/journal.mjs')],{cwd,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
});

test('release packages, CLI and Core share the AuthRook identity',()=>{
  const read=file=>readFileSync(file,'utf8');
  const cargo=read('Cargo.toml');
  assert.match(cargo,/^name = "authrook"$/m);
  const version=cargo.match(/^version = "([^"]+)"$/m)[1];
  const root=JSON.parse(read('package.json'));
  assert.equal(root.name,'authrook-workspace');
  assert.equal(root.private,true);
  for(const dir of ['cli','server','client']) {
    const manifest=JSON.parse(read('packages/'+dir+'/package.json'));
    assert.equal(manifest.name,dir==='cli'?'authrook':'@authrook/'+dir);
    assert.equal(manifest.version,version);
    assert.equal(manifest.repository.url,'git+https://github.com/jerineacebes/authrook.git');
    if(dir==='cli') assert.deepEqual(manifest.bin,{authrook:'bin.js'});
  }
  const help=spawnSync(process.execPath,['packages/cli/bin.js','--help'],{encoding:'utf8'});
  assert.equal(help.status,0);
  assert.ok(help.stdout.startsWith('AuthRook '+version));
  assert.doesNotMatch(help.stdout,/--profile/);
});

test('Studio and demo use the supplied artwork in their restricted asset lists',()=>{
  const read=file=>readFileSync(file,'utf8');
  for(const name of ['authrook-black','authrook-white','authrook-r-black','authrook-r-white','favicon']) {
    const svg=read('brand/'+name+'.svg');
    assert.match(svg,/aria-label="AuthRook"/);
    assert.ok(read('src/admin/dashboard.rs').includes('../../brand/'+name+'.svg'));
  }
  for(const name of ['index','setup']) {
    const page=read('packages/cli/local/'+name+'.html');
    assert.ok(page.includes('src="/authrook-black.svg"'));
    assert.ok(page.includes('href="/favicon.svg"'));
  }
});
