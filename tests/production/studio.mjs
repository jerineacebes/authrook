// Runs only inside the disposable test client. Never print proofs or bodies.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {request} from 'node:https';
import {gunzipSync} from 'node:zlib';
import {setTimeout as sleep} from 'node:timers/promises';
import {totp} from './totp.mjs';

const studio='https://studio:8443', app='https://proxy:8443';
const ca=readFileSync('/ca.crt'), mode=process.argv[2];
const password='synthetic studio initial passphrase', updated='synthetic studio replacement passphrase';
const prefix='__Host-authrook-admin=';
const file='/tmp/owner.json';
const state=()=>JSON.parse(readFileSync(file));
const save=data=>writeFileSync(file,JSON.stringify(data),{mode:0o600});
function call(path,body,cookie='',origin=studio,host=studio,gzip=false) {
  return new Promise((resolve,reject)=>{
    const req=request(host+path,{ca,method:body?'POST':'GET',
      headers:{origin,cookie,'content-type':'application/json',...(gzip?{'accept-encoding':'gzip'}:{})}},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>{
        const bytes=Buffer.concat(chunks);
        const text=(res.headers['content-encoding']==='gzip'?gunzipSync(bytes):bytes).toString();
        resolve({status:res.statusCode,headers:res.headers,text});
      });
    });
    req.on('error',reject);
    req.setTimeout(10000,()=>req.destroy(Error('timeout')));
    req.end(JSON.stringify(body));
  });
}
async function api(path,body,cookie='',expected=200) {
  const result=await call('/api/admin/'+path,body,cookie);
  assert.ok([expected].flat().includes(result.status),path+' returned '+result.status);
  assert.equal(result.headers['cache-control'],'no-store');
  const set=result.headers['set-cookie']?.[0];
  if(result.status!==200 || !['login','reauthenticate','logout','revoke-all'].includes(path)) assert.ok(!set);
  if(set) {
    assert.ok(set.startsWith(prefix));
    assert.ok(set.endsWith('; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+
      (['login','reauthenticate'].includes(path)?'1800':'0')));
  }
  return {...JSON.parse(result.text),status:result.status,cookie:set?.split(';')[0]};
}
async function firstCode(secret) {
  // Leave ample time before the previous step leaves the verifier window.
  if(Date.now()%30000>26000) await sleep(4100);
  return totp(secret,-1);
}
if(mode==='expired'){
  for(let n=0;n<40;n++) {
    if((await call('/api/admin/me').catch(()=>null))?.status===401) break;
    await sleep(250);
  }
  const page=await call('/');
  assert.equal(page.status,200);
  assert.match(page.headers['content-type'],/^text\/html/);
  assert.match(page.headers['content-security-policy'],/script-src 'self'/);
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.equal(page.headers['cache-control'],'no-store');
  assert.ok(page.text.includes('/studio.mjs') && !page.text.includes('proxy:8443'));
  for(const [path,mime] of [['studio.css','text/css'],['studio.mjs','text/javascript'],
      ['geist.woff2','font/woff2'],...['favicon','authrook-black','authrook-white','authrook-r-black','authrook-r-white'].map(name=>[name+'.svg','image/svg+xml'])]) {
    const asset=await call('/'+path);
    assert.equal(asset.status,200,path);
    assert.equal(asset.headers['content-type'],mime);
    if(path==='studio.mjs'||path==='studio.css') {
      const compressed=await call('/'+path,undefined,'',studio,studio,true);
      assert.equal(compressed.headers['content-encoding'],'gzip');
      assert.equal(compressed.text,asset.text);
      assert.equal(compressed.headers['cache-control'],'no-store');
    }
    assert.equal((await call('/'+path,undefined,'',app,app)).status,404);
  }
  assert.equal((await call('/unlisted.js')).status,404);
  assert.equal((await call('/',undefined,'',app)).status,403);
  console.log('PASS private dashboard assets, CSP, origin checks and public isolation');
  const appCookie=readFileSync('/tmp/session','utf8');
  assert.equal((await call('/api/admin/me',undefined,appCookie,app,app)).status,404);
  assert.equal((await call('/api/auth/me')).status,404);
  assert.equal((await call('/api/admin/login',{},'',app)).status,403);
  await api('me',undefined,appCookie,401);
  for(const path of ['dashboard','overview','users','sessions','policy','email','audit','health','mail']) {
    await api(path,undefined,appCookie,401);
    assert.equal((await call('/api/admin/'+path,undefined,appCookie,app,app)).status,404);
  }
  await api('me',undefined,prefix+appCookie.split('=')[1],401);
  await api('setup',{ticket:readFileSync(0,'utf8')},'',401);
} else if(mode==='setup'){
  const ticket=readFileSync(0,'utf8');
  const starts=await Promise.all([1,2].map(()=>api('setup',{ticket},'',[200,401])));
  assert.equal(starts.filter(r=>r.status===200).length,1);
  const {grant,secret}=starts.find(r=>r.status===200).data;
  await api('confirm',{grant,password:'short',code:'bad'},'',400);
  await api('confirm',{grant,password,code:'bad'},'',401);
  const code=await firstCode(secret);
  const confirmed=await api('confirm',{grant,password,code});
  assert.equal(new Set(confirmed.data.codes).size,8);
  await api('confirm',{grant,password,code},'',401);
  await api('login',{password,code},'',401);
  await api('login',{password,code:confirmed.data.codes[0]},'',401);
  const login={password,code:totp(secret)};
  const attempts=await Promise.all([1,2].map(()=>api('login',login,'',[200,401])));
  assert.equal(attempts.filter(r=>r.status===200).length,1);
  const {cookie}=attempts.find(r=>r.status===200);
  const owner=(await api('me',undefined,cookie)).data;
  assert.equal(owner.role,'owner');
  assert.equal(owner.project,app);
  assert.ok(owner.expiresIn>590 && owner.expiresIn<=600);
  assert.equal(owner.recent,true);
  assert.equal((await call('/api/auth/me',undefined,'__Host-authrook='+cookie.split('=')[1],app,app)).status,401);
  await api('me',undefined,cookie+'; '+cookie,401);
  save({secret,cookie,codes:confirmed.data.codes});
  console.log('PASS one-use operator setup, MFA replay protection and cross-cookie denial');
} else if(mode==='settings'){
  const cookie=readFileSync(0,'utf8');
  const read=async()=> (await api('email',undefined,cookie)).data;
  const initial=await read();
  assert.deepEqual(initial.paths.signup,['/account/activate','/account/welcome']);
  assert.ok(initial.delivery.workerOnline && initial.delivery.testEnabled);
  assert.ok(!/synthetic-probe|mail\.invalid|username|smtp_password|sealed|key_id/.test(JSON.stringify(initial)));
  const edit={kind:'signup',revision:1,path:'/account/welcome',template:{subject:'Fixture welcome',body:'Hello\n{{link}}'}};
  for(const invalid of [{path:'/account/reset'},{path:'//elsewhere'},{kind:'security'},
      {template:{subject:'Bad\nBcc',body:'{{link}}'}},{template:{subject:'Bad',body:'https://other.test\n{{link}}'}},
      {template:{subject:'Bad',body:'{{link}}\n{{link}}'}},{smtp_password:'private_marker'}]){
    await api('email',{...edit,...invalid},cookie,400);
  }
  assert.deepEqual((await read()).templates,initial.templates);
  const edits=await Promise.all([1,2].map(()=>api('email',edit,cookie,[200,409])));
  assert.equal(edits.filter(r=>r.status===200).length,1);
  const saved=await read();
  assert.equal(saved.templates.signup.revision,2);
  assert.equal(saved.templates.signup.path,edit.path);
  assert.equal(saved.templates.signup.subject,edit.template.subject);
  assert.deepEqual(saved.templates.reset,initial.templates.reset);
  const probe={kind:'signup',revision:2};
  await api('email/test',{...probe,to:'private_marker'},cookie,400);
  await api('email/test',{...probe,revision:1},cookie,409);
  assert.deepEqual((await api('email/test',probe,cookie)).data,{queued:true});
  await api('email/test',probe,cookie,429);
  const history=(await api('audit',undefined,cookie)).data.items;
  const owner=(await api('me',undefined,cookie)).data.id;
  for (const action of ['email_signup_updated','email_signup_test']) {
    assert.equal(history.filter(e=>e.actorId===owner && e.action===action).length,1);
  }
  assert.ok(!JSON.stringify(history).includes(edit.template.subject));
  console.log('PASS email validation, approved paths, revision race, test limits and redacted audit');
} else if(mode==='rollback'){
  const cookie=readFileSync(0,'utf8');
  const subject=(await api('users/search',{email:'manage@example.test'},cookie)).data;
  const failed=await api('users/'+subject.id+'/disable',{revision:subject.revision},cookie,503);
  assert.equal(failed.code,'unavailable');
  assert.equal((await api('users/'+subject.id,undefined,cookie)).data.disabledAt,null);
} else if(mode==='manage'){
  const cookie=readFileSync(0,'utf8');
  const get=async path=>(await api(path,undefined,cookie)).data;
  const summary=await api('dashboard',undefined,cookie);
  assert.equal(summary.session.role,'owner');
  assert.ok(summary.data.audit.items.length<=4);
  assert.deepEqual(Object.keys(summary.data.health).sort(),['alerts','backupAt','status']);
  const overview=await get('overview');
  assert.equal(summary.data.overview.users,overview.users);
  assert.ok(overview.users>=2 && overview.sessions>=2 && overview.mfa>=1);
  assert.equal(overview.hours.length,24);
  assert.ok(overview.hours.some(hour=>hour.success>0));
  assert.ok(!/private_marker|example\.test|token|digest|secret/.test(JSON.stringify(overview)));
  const one=await get('users?limit=1');
  assert.equal(one.items.length,1);
  assert.equal(one.items[0].id,one.next);
  const two=await get('users?limit=1&after='+one.next);
  assert.notEqual(two.items[0].id,one.next);
  for(const path of ['users?limit=51','sessions?limit=0','users?after=bad','audit?before=-1','audit?actor=user','audit?outcome=error',
    'audit?hours=12','audit?id=0','audit?subject=wrong','audit?action=bad%20value','audit?unknown=1','users?private_marker=1']) {
    await api(path,undefined,cookie,400);
  }
  const target=(await api('users/search',{email:'MANAGE@example.test'},cookie)).data;
  const profile=await get('profiles/'+target.id);
  assert.deepEqual(profile.user,target);
  assert.ok(profile.sessions.items.every(s=>s.userId===target.id));
  assert.deepEqual((await api('profiles/search',{email:target.email},cookie)).data,profile);
  assert.deepEqual(Object.keys(target).sort(),['createdAt','disabledAt','email','id','mfa','revision','verifiedAt']);
  assert.equal(target.mfa,false);
  const path='users/'+target.id;
  assert.deepEqual(await get(path),target);
  const sessions='sessions?userId='+target.id;
  const first=await get(sessions+'&limit=1');
  const second=await get(sessions+'&limit=1&after='+first.next);
  assert.equal(second.next,null);
  assert.notEqual(first.items[0].id,second.items[0].id);
  const other=(await api('users/search',{email:'user@example.test'},cookie)).data;
  assert.equal(other.mfa,true);
  const change={revision:target.revision,sessionId:first.items[0].id};
  await api('users/'+other.id+'/revoke-session',{...change,revision:other.revision},cookie,404);
  assert.equal((await get(sessions)).items.length,2);
  const revoked=(await api(path+'/revoke-session',change,cookie)).data;
  assert.equal((await get(sessions)).items.length,1);
  const policy=await get('policy');
  await api('policy',{revision:policy.revision,login_limit:99},cookie,400);
  await api('policy',{revision:policy.revision,mail_key:'private_marker'},cookie,400);
  const update={revision:policy.revision,session_seconds:600};
  const edits=await Promise.all([1,2].map(()=>api('policy',update,cookie,[200,409])));
  assert.equal(edits.filter(r=>r.status===200).length,1);
  const current=await get('policy');
  assert.equal(current.session_seconds,600);
  await api('policy',{revision:current.revision,session_seconds:policy.session_seconds},cookie);
  for (const mode of ['disabled','optional','required']) {
    const {revision}=await get('policy');
    await api('policy',{revision,mfa_mode:mode},cookie);
    assert.equal((await get('policy')).mfa_mode,mode);
  }
  const health=await get('health');
  assert.equal(health.database,'reachable');
  assert.ok(health.coreLastSeen && health.mail.workerLastSeen);
  assert.ok(health.backupAgeSeconds>=3500 && health.backupAgeSeconds<4000);
  const mail=await get('mail');
  assert.ok(mail.pending>=1 && mail.observedAt && mail.byKind && mail.delivery);
  assert.equal(mail.pending,Object.values(mail.byKind).reduce((n,k)=>n+k.queued+k.leased+k.retry,0));
  assert.ok(!/templates|subject|body|address|recipient/i.test(JSON.stringify(mail)));
  const history=await get('audit');
  const owner=(await get('me')).id;
  assert.ok(history.items.some(e=>e.actorId===owner && e.actor==='studio' && e.action==='policy_updated' && !e.operator));
  assert.ok(revoked.changed && history.items.some(e=>e.id===revoked.eventId && e.actorId===owner && e.subject===target.id && e.action==='revoke-session'));
  assert.equal((await get('audit?before='+history.items[0].id)).items[0].id,history.items[1].id);
  assert.ok(!/private_marker|example\.test|token|sealed|digest|grant|phc|ciphertext|passphrase|secret|key_id/i.test(
    JSON.stringify([health,mail,history,first,second,current])));
  const query='audit?actor=studio&hours=24&action=revoke-session&subject='+target.id+'&id='+revoked.eventId;
  assert.deepEqual(await get(query+'&outcome=success'),{items:history.items.filter(e=>e.id===revoked.eventId),next:null});
  assert.deepEqual(await get(query+'&outcome=denied'),{items:[],next:null});
  const reset=(await api(path+'/request-reset',{revision:target.revision},cookie)).data;
  assert.deepEqual(Object.keys(reset).sort(),['changed','eventId']);
  assert.ok(reset.changed && (await get('audit')).items.some(e=>e.id===reset.eventId &&
    e.actorId===owner && e.subject===target.id && e.action==='request-reset'));
  console.log('PASS bounded user and session reads, redaction, policy race, audit actor and health');
} else if(mode==='lifecycle'){
  const cookie=readFileSync(0,'utf8');
  const subject=(await api('users/search',{email:'manage@example.test'},cookie)).data;
  const path='users/'+subject.id;
  const read=async ()=>(await api(path,undefined,cookie)).data;
  const owner=(await api('me',undefined,cookie)).data.id;
  const post=async(op,data,expected=200)=>{
    const result=await api(path+'/'+op,data,cookie,expected);
    if(expected!==200) return;
    assert.equal(result.data.changed,true);
    assert.match(result.data.eventId,/^[1-9]\d*$/);
    const history=(await api('audit',undefined,cookie)).data.items;
    const event=history.find(e=>e.id===result.data.eventId);
    const action=['disable','reactivate','delete'].includes(op)?op+'-user':op;
    assert.ok(event && event.actorId===owner && event.action===action &&
      event.subject===(op==='delete'?null:subject.id) && event.outcome==='success',op);
  };
  await post('revoke-sessions',{revision:subject.revision});
  assert.equal((await api('sessions?userId='+subject.id,undefined,cookie)).data.items.length,0);
  await post('disable',{revision:subject.revision},409);
  await post('disable',{revision:(await read()).revision});
  assert.ok((await read()).disabledAt);
  await post('reactivate',{revision:(await read()).revision});
  await post('revoke-credentials',{revision:(await read()).revision});
  const revision=(await read()).revision;
  await post('delete',{revision},400);
  await post('delete',{revision,confirm:subject.id});
  await api(path,undefined,cookie,404);
  const receipt=(await api('audit',undefined,cookie)).data.items.find(e=>e.action==='delete-user');
  assert.ok(receipt.actorId && receipt.actor==='studio' && receipt.subject===null);
  console.log('PASS audited account actions, stale versions and explicit deletion confirmation');
} else if(mode==='refresh'){
  const {cookie,secret,codes}=state();
  assert.equal((await api('me',undefined,cookie)).data.recent,false);
  const settings=(await api('policy',undefined,cookie)).data;
  await api('email/test',{kind:'signup',revision:2},cookie,403);
  await api('email',{kind:'reset',revision:1,path:'/account/reset',template:{subject:'Reset',body:'{{link}}'}},cookie,403);
  await api('policy',{revision:settings.revision,registration_open:false},cookie,403);
  const subject=(await api('users?limit=1',undefined,cookie)).data.items[0];
  assert.equal((await api('users/'+subject.id+'/disable',{revision:subject.revision},cookie,403)).code,'recent_auth_required');
  assert.equal((await api('revoke-all',{},cookie,403)).code,'recent_auth_required');
  const fresh=await api('reauthenticate',{password,code:totp(secret,1)},cookie);
  assert.ok(fresh.cookie && fresh.cookie!==cookie);
  await api('me',undefined,cookie,401);
  // The verifier already spent the next step during reauthentication.
  await sleep(30100-Date.now()%30000);
  const replaced=await api('recovery-codes',{password,code:totp(secret,1)},fresh.cookie);
  assert.equal(new Set(replaced.data.codes).size,8);
  assert.ok(replaced.data.codes.every(value=>!codes.includes(value)));
  save({cookie:fresh.cookie,codes:replaced.data.codes,old:codes[0]});
} else if(mode==='recovery'){
  const ticket=readFileSync(0,'utf8');
  const {cookie,codes}=state();
  await api('recover',{ticket,code:state().old},'',401);
  await api('me',undefined,cookie);
  const proof={ticket,code:codes[0]};
  const {grant,secret}=(await api('recover',proof)).data;
  await api('recover',proof,'',401);
  await api('me',undefined,cookie,401);
  const confirmed=await api('confirm',{grant,password:updated,code:await firstCode(secret)});
  assert.ok(confirmed.data.codes.every(code=>!codes.includes(code)));
  save({secret,cookie,codes});
} else if(mode==='recovered'){
  const {cookie,secret}=state();
  await api('me',undefined,cookie,401);
  await api('login',{password,code:totp(secret)},'',401);
  const fresh=await api('login',{password:updated,code:totp(secret)});
  await api('revoke-all',{},fresh.cookie);
  await api('me',undefined,fresh.cookie,401);
  const next=await api('login',{password:updated,code:totp(secret,1)});
  save({cookie:next.cookie});
  console.log('PASS recent MFA, session rotation, recovery and revoke-all');
} else if(mode==='idle'){
  await api('me',undefined,state().cookie,401);
  await api('overview',undefined,state().cookie,401);
} else if(mode==='before-revoke'){
  await api('me',undefined,state().cookie);
} else if(mode==='revoked'){
  await api('me',undefined,state().cookie,401);
} else if(mode==='limits'){
  for(let n=0;n<5;n++) await api('login',{password:'bad',code:'bad'},'',401);
  assert.equal((await api('login',{password:'bad',code:'bad'},'',429)).code,'rate_limited');
  // Use a route outside the shared sign-in budget for the proxy check.
  let limited;
  for(let n=0;n<50;n++) {
    const r=await call('/api/admin/me',{});
    if(r.status===429) { limited=r; break; }
    assert.equal(r.status,405);
  }
  assert.ok(limited);
  assert.equal(limited.headers['retry-after'],'4');
  assert.equal(limited.headers['cache-control'],'no-store');
  assert.equal(JSON.parse(limited.text).code,'rate_limited');
  console.log('PASS independent Studio and gateway throttles with JSON retry guidance');
} else throw Error('unknown test phase');
