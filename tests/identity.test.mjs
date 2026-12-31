import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createAuth } from '@ferrulatch/server';
import { environment } from '../packages/cli/identity.js';
import { checkPages, config, update, validate } from '../packages/cli/project.js';

function project(t,profile='ferrulatch') {
  const cwd=mkdtempSync(join(tmpdir(),'identity-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const cli=(...args)=>spawnSync(process.execPath,[resolve('packages/cli/bin.js'),...args],{cwd,encoding:'utf8'});
  assert.equal(cli('init','--profile',profile).status,0);
  const path=file=>join(cwd,'.'+profile,file);
  const read=file=>readFileSync(path(file),'utf8');
  return {cwd,path,read,cli};
}

test('root installer pins the project and never replaces existing mail credentials',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'root-install-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  writeFileSync(join(cwd,'init.mjs'),readFileSync('init.mjs'));
  const run=(...args)=>spawnSync(process.execPath,['init.mjs',...args],{cwd,encoding:'utf8',
    env:{...process.env,COMPOSE_PROJECT_NAME:'original-project'}});
  const file=join(cwd,'.env');
  assert.equal(run().status,0);
  const initial=readFileSync(file,'utf8');
  assert.ok(initial.startsWith('COMPOSE_PROJECT_NAME=original-project\nFERRULATCH_COOKIE_PROFILE=ferrulatch\n'));
  assert.notEqual(run().status,0);
  assert.match(run('--pin-project','other-project').stderr,/Conflicting/);
  assert.ok(readFileSync(file,'utf8')===initial);
  for(const name of ['AUTHROOK_MAIL_KEY','AUTHROOK_MAIL_KEY_FILE','FERRULATCH_MAIL_KEY_FILE']) {
    const existing=initial.replace('FERRULATCH_MAIL_KEY=',name+'=');
    writeFileSync(file,existing);
    assert.equal(run('--add-mail-key').status,0);
    assert.ok(readFileSync(file,'utf8')===existing);
  }
});

test('normalize both names for every setting, rejecting ambiguous or invalid assignments',()=>{
  for(const suffix of ['ENV','KEY','ADMIN_KEY','MAIL_KEY','KEY_FILE','ADMIN_KEY_FILE','MAIL_KEY_FILE',
    'VERIFY_PATH','RESET_PATH','VERIFY_ALTERNATES','RESET_ALTERNATES','IMAGE','APP_DIR','SECRET_DIR','COOKIE_PROFILE']) {
    const value=suffix==='ENV'?'production':suffix==='COOKIE_PROFILE'?'authrook':'private_marker';
    const old='FERRULATCH_'+suffix, next='AUTHROOK_'+suffix;
    assert.deepEqual(environment({[old]:value}),environment({[next]:value}));
    for(const duplicate of [value,'']) assert.throws(()=>environment({[old]:value,[next]:duplicate}),
      error=>/unique/.test(error.message) && !error.message.includes('private_marker'));
  }
  for(const name of ['KEY','ADMIN_KEY','MAIL_KEY']) {
    for(const a of ['AUTHROOK_','FERRULATCH_']) for(const b of ['AUTHROOK_','FERRULATCH_'])
      assert.throws(()=>environment({[a+name]:'key',[b+name+'_FILE']:'file'}),/exactly one/);
  }
  assert.throws(()=>environment({AUTHROOK_ENV:''}),/environment/);
  assert.throws(()=>environment({AUTHROOK_COOKIE_PROFILE:'auto'}),/profile/);
});

test('update preserves comments and preflight verifies configured alternate routes',async t=>{
  const {read}=project(t);
  const settings=read('.env');
  const comment='# '+settings.match(/^FERRULATCH_IMAGE=.*$/m)[0]+'\n';
  const next=update(comment+settings,{FERRULATCH_IMAGE:'example:v2'});
  assert.ok(next.startsWith(comment));
  const c=validate(config(next+'AUTHROOK_VERIFY_ALTERNATES=/old,/older\nFERRULATCH_RESET_ALTERNATES=\n'));
  assert.equal(c.FERRULATCH_IMAGE,'example:v2');
  const paths=[];
  t.mock.method(globalThis,'fetch',async url=>{
    paths.push(new URL(url).pathname);
    return new Response('',{headers:{'content-type':'text/html'}});
  });
  await checkPages(c);
  assert.deepEqual(paths,['/verify-email','/reset-password','/old','/older']);
});

for(const profile of ['authrook','ferrulatch']) {
  test(profile+' discovery, mixed spelling, file keys, settings and operation lock',t=>{
    const {cwd,read,path,cli}=project(t,profile);
    const original=read('.env');
    const initial=config(original);
    assert.equal(initial.FERRULATCH_COOKIE_PROFILE,profile);
    assert.ok(initial.COMPOSE_PROJECT_NAME.startsWith(profile+'-'));
    assert.ok(!existsSync(join(cwd,profile==='authrook'?'.ferrulatch':'.authrook')));
    const secretFile=path('key');
    writeFileSync(secretFile,initial.FERRULATCH_KEY+'\r\n');
    const mixed=original.replace(/^(AUTHROOK|FERRULATCH)_KEY=.*$/m,()=>'AUTHROOK_KEY_FILE='+secretFile)
      .replace(/^(AUTHROOK|FERRULATCH)_IMAGE=/m,'FERRULATCH_IMAGE=');
    const next=update(mixed,{FERRULATCH_IMAGE:'example:v2'});
    assert.ok(validate(config(next)).FERRULATCH_KEY===initial.FERRULATCH_KEY);
    assert.ok(next.includes('FERRULATCH_IMAGE=example:v2') && !next.includes(initial.FERRULATCH_KEY));
    assert.throws(()=>config(next+'FERRULATCH_KEY=private_marker\n'),/exactly one/);
    assert.throws(()=>config(next.replace(initial.COMPOSE_PROJECT_NAME,'authrook-../bad')),/project/);
    writeFileSync(path('operation.lock'),'owned');
    assert.match(cli('start').stderr,/Another operation/);
    assert.equal(read('operation.lock'),'owned');
    mkdirSync(join(cwd,profile==='authrook'?'.ferrulatch':'.authrook'));
    assert.match(cli('start','--studio').stderr,/Both project/);
    assert.ok(original===read('.env'));
  });

  test(profile+' incomplete project never triggers automatic initialization',t=>{
    const {path,cli,cwd}=project(t,profile);
    rmSync(path('.env'));
    for(const args of [['init'],['start','--studio'],['preflight'],['upgrade'],['rollback']])
      assert.match(cli(...args).stderr,/Incomplete project/);
    for(const dir of ['.ferrulatch','.authrook']) for(const f of ['.env','operation.lock'])
      assert.ok(!existsSync(join(cwd,dir,f)));
  });

  for(const secure of [false,true]) test(profile+' SDK forwards only the selected cookie, secure '+secure,async()=>{
    const prefix=secure?'__Host-':'';
    const selected=prefix+profile+'='+'x'.repeat(43);
    const other=prefix+(profile==='authrook'?'ferrulatch':'authrook')+'='+'y'.repeat(43);
    const sent=[];
    const auth=createAuth({url:'https://service.example.test',secure,cookieProfile:profile,fetch:async(_,opts)=>{
      sent.push(opts.headers.cookie);
      return new Response(null,{status:401});
    }});
    for(const cookie of [other,selected+'; '+other,other+'; '+selected,selected+'; '+selected,
      selected+'; '+other.split('=')[0]+' =bad',selected+', '+selected,selected.slice(1),'__Host-'+profile+'-admin='+'x'.repeat(43)])
      assert.equal(await auth.getUser({headers:{cookie}}),null);
    assert.equal(sent.length,0);
    assert.equal(await auth.getUser({headers:{cookie:'theme=dark; '+selected}}),null);
    assert.deepEqual(sent,[selected]);
    assert.throws(()=>createAuth({url:'https://service.example.test',cookieProfile:'auto'}),/cookieProfile/);
  });
}

// A child process gives each test a real project directory without changing the
// test runner's working directory or touching a developer's local project.
test('restart replays each interrupted upgrade and rollback write under the project lock',t=>{
  const {cwd}=project(t);
  const child=spawnSync(process.execPath,[resolve('tests/compatibility/journal.mjs')],{cwd,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
});
