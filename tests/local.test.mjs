import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import { mount } from '../packages/cli/local/app.mjs';
import { onboard } from '../packages/cli/local/setup.js';

function page(t,route='/',setup=false) {
  const html=readFileSync('packages/cli/local/'+(setup?'setup':'index')+'.html','utf8');
  const dom=new JSDOM(html,{url:(setup?'https://studio.localhost:9443':'http://localhost:3000')+route});
  t.after(()=>dom.window.close());
  return dom.window.document;
}
async function submit(doc,fields={}) {
  for(const [key,value] of Object.entries(fields)) doc.getElementById(key).value=value;
  await doc.querySelector('form').onsubmit({preventDefault(){}});
}

test('owner requires a ticket and valid MFA before showing single-use recovery codes',async t=>{
  const doc=page(t,'/setup',true);
  const calls=[];
  onboard(doc,async(url,options)=>{
    calls.push([url,JSON.parse(options.body)]);
    assert.equal(options.redirect,'error');
    return calls.length===1?Response.json({data:{grant:'opaque',secret:'SETUPKEY'}}):
      calls.length===2?Response.json({}, {status:401}):Response.json({data:{codes:Array.from({length:8},(_,i)=>'saved-'+i)}});
  });
  await submit(doc,{ticket:'private'});
  assert.equal(doc.querySelector('code').textContent,'SETUPKEY');
  assert.equal(doc.getElementById('ticket'),null);
  await submit(doc,{password:'synthetic',code:'000000'});
  assert.match(doc.querySelector('[role=alert]').textContent,/Check/);
  assert.equal(doc.querySelector('pre'),null);
  await submit(doc,{code:'123456'});
  assert.deepEqual(calls[2],['/api/admin/confirm',{password:'synthetic',grant:'opaque',code:'123456'}]);
  assert.equal(doc.querySelector('pre').textContent.split('\n').length,8);
  assert.doesNotMatch(doc.body.innerHTML,/SETUPKEY|opaque|synthetic/);
});

test('demo handles MFA challenge, invalid code, successful session and sign out',async t=>{
  const doc=page(t);
  let user;
  const auth={getUser:async()=>user,signOut:async()=>{user=null;},signIn:async input=>{
    return {nextStep:'VERIFY_MFA'};
  },confirmSignIn:async input=>{
    if(input.code!=='123456') throw Error('Invalid code');
    assert.equal(input.password,undefined);
    user={email:'test@example.test'};
    return {signedIn:true};
  }};
  await mount(doc,auth,'/');
  await submit(doc,{email:'test@example.test',password:'example'});
  assert.ok(!doc.getElementById('password'));
  await submit(doc,{code:'111111'});
  assert.match(doc.body.textContent,/Invalid code/);
  await submit(doc,{code:'123456'});
  assert.equal(doc.querySelector('code').textContent,'test@example.test');
  await submit(doc);
  assert.ok(doc.getElementById('password'));
});

test('verification and reset require user action, respect policy and preserve MFA',async t=>{
  let count=0;
  const auth={getPolicy:async()=>({registrationOpen:false,passwordMinChars:21}),
    verifyEmail:async()=>{count++;return {enrollment:{grant:'id',secret:'KEY'}};},
    confirmEnrollment:async({grant})=>{assert.equal(grant,undefined);return {codes:['one','two']};},
    resetPassword:async()=>({enrollment:null})};
  const closed=page(t,'/?signup');
  await mount(closed,auth,'/');
  assert.match(closed.body.textContent,/Registration closed/);
  const doc=page(t);
  await mount(doc,auth,'/verify-email',null);
  assert.match(doc.body.textContent,/Invalid link/);
  await mount(doc,auth,'/verify-email','proof');
  assert.equal(count,0);
  assert.match(doc.body.textContent,/21\+/);
  await submit(doc,{password:'example'});
  assert.equal(count,1);
  await submit(doc,{code:'123456'});
  assert.equal(doc.querySelector('pre').textContent,'one\ntwo');
  await mount(doc,auth,'/reset-password','reset');
  await submit(doc,{password:'new'});
  assert.match(doc.body.textContent,/Password updated/);
  assert.ok(!doc.querySelector('pre'));
});

test('invalid demo requests fail before project creation and samples are opt-in',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'local-checks-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const cli=(...args)=>spawnSync(process.execPath,[resolve('packages/cli/bin.js'),...args],{cwd,encoding:'utf8'});
  for(const args of [['--samples'],['--demo','--demo-port','8080'],['--studio','--studio-port','8025'],
    ['--demo','--studio','--demo-port','9443'],['--demo','--demo-port','3000/attack']]) {
    assert.equal(cli('start',...args).status,1);
    assert.ok(!existsSync(join(cwd,'.authrook')));
  }
  assert.equal(cli('init','--origin','http://localhost:4200').status,0);
  assert.match(cli('samples').stderr,/demo/);
  assert.match(cli('start','--demo').stderr,/fresh project/);
  assert.ok(!existsSync(join(cwd,'.authrook','samples.json')));
});
