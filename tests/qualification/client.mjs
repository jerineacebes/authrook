// Runs exclusively in the disposable internal Docker network.
import { request } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { totp } from './totp.mjs';
import { createAuth } from './server.mjs';
import { Samples } from './metrics.mjs';

const [mode,...args]=process.argv.slice(2);
const file='/tmp/state.json';
const state=mode==='seed'?{users:[]}:JSON.parse(readFileSync(file));
const save=()=>writeFileSync(file,JSON.stringify(state),{mode:0o600});
function requireResult(ok,reason) { if(!ok) throw Error(reason); }
async function api(route,body,cookie='',target='core',expected=200) {
  const admin=target==='admin';
  const headers={origin:admin?'https://studio.localhost:9443':'http://localhost:8080',
    cookie,'content-type':'application/json'};
  if(admin) return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:8081,path:'/api/admin/'+route,
      method:body?'POST':'GET',headers:{...headers,host:'studio.localhost:9443'}},res=>{
      let data='';
      res.on('data',chunk=>data+=chunk);
      res.on('end',()=>{
        const issued=res.headers['set-cookie']?.[0].split(';')[0];
        if(res.statusCode!==expected || (issued && expected!==200)) return reject(Error(route+' HTTP '+res.statusCode));
        resolve({data:JSON.parse(data).data,cookie:issued});
      });
    });
    req.on('error',reject);
    req.setTimeout(8000,()=>req.destroy(Error('timeout')));
    req.end(JSON.stringify(body));
  });
  const address=target+':8080/api/auth';
  const r=await fetch('http://'+address+'/'+route,{method:body?'POST':'GET',headers,body:JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(8000)});
  const data=(await r.json()).data;
  const issued=r.headers.get('set-cookie')?.split(';')[0];
  requireResult(r.status===expected && (expected===200 || (!issued && !data)),route+' HTTP '+r.status);
  return {data,cookie:issued};
}
const admin=(route,body,cookie,status)=>api(route,body,cookie,'admin',status);
const credentials=({email,password},code)=>({email,password,code});
const [known,disabled,removed,...pool]=state.users;
async function session(user,host) {
  const {data}=await api('me',undefined,user.cookie,host);
  requireResult(data.id===user.id && data.mfa===true,'Unexpected identity');
}


if(mode==='seed') {
  for(let n=0;n<28;n++) {
    const user={email:'fixture'+n+'@example.test',password:randomUUID()};
    const enrollment=(await api('verify',{token:'fixture-'+n,password:user.password})).data.enrollment;
    user.secret=enrollment.secret;
    const first=await api('mfa/confirm',{grant:enrollment.grant,code:totp(user.secret)});
    user.cookie=first.cookie;
    user.codes=first.data.codes;
    user.id=(await api('me',undefined,user.cookie)).data.id;
    state.users.push(user);
  }
  const {data:{grant,secret}}=await admin('setup',{ticket:'fixture-ticket'});
  const password=randomUUID();
  if(Date.now()%30000>26500) await sleep(3600);
  await admin('confirm',{grant,code:totp(secret,-1),password});
  const {cookie}=await admin('login',{password,code:totp(secret)});
  state.owner={cookie,password,secret,id:(await admin('me',undefined,cookie)).data.id};
  save();
} else if(mode==='headless') {
  const set=async mfa_mode=>{
    const {revision}= (await admin('policy',undefined,state.owner.cookie)).data;
    await admin('policy',{revision,mfa_mode},state.owner.cookie);
  };
  const sample=pool.slice(0,12);
  const times={passwordOnly:new Samples(),combined:new Samples(),twoStep:new Samples(),
    confirmation:new Samples(),coreRead:new Samples(),serverRead:new Samples()};
  const server=createAuth({url:'http://core:8080',secure:false});
  await set('disabled');
  let weak;
  for(const who of sample) {
    const start=performance.now();
    const login=await api('login',credentials(who));
    times.passwordOnly.add(performance.now()-start,true);
    requireResult(login.cookie && login.data.user.mfa===false,'Expected password-only session');
    weak=login.cookie;
  }
  await set('optional');
  await api('me',undefined,weak,'peer',401);
  await set('disabled');
  await api('me',undefined,weak,'core',401);
  await set('required');
  await session(known,'peer');
  for(const who of sample) {
    let start=performance.now();
    const one=await api('login',credentials(who,who.codes[6]));
    times.combined.add(performance.now()-start,true);
    requireResult(one.data.user.id===who.id && one.data.user.mfa,'Missing signed-in identity');
    start=performance.now();
    await session(who,'core');
    times.coreRead.add(performance.now()-start,true);
    start=performance.now();
    const user=await server.getUser({headers:{cookie:who.cookie}});
    times.serverRead.add(performance.now()-start,true);
    requireResult(user?.id===who.id && user.mfa,'Server SDK lost identity');
    start=performance.now();
    const {data:{challenge:token}}=await api('login',credentials(who));
    const factor=performance.now();
    const two=await api('login/confirm',{token,code:who.codes[7]},'','peer');
    times.confirmation.add(performance.now()-factor,true);
    times.twoStep.add(performance.now()-start,true);
    requireResult(two.data.user.id===who.id && two.data.user.mfa,'Challenge crossed identities');
  }
  console.log(JSON.stringify(times));
} else if(mode==='load') {
  const [seconds,rate,interval]=args.map(Number);
  const metrics={endToEnd:new Samples(),session:new Samples(),password:new Samples(),factor:new Samples(),reset:new Samples()};
  const pending=new Set();
  let missed=0, logins=0, requests=0;
  async function measure(kind,work) {
    const start=performance.now();
    let ok=false;
    try { await work(); ok=true; } finally { metrics[kind].add(performance.now()-start,ok); }
  }
  function submit(work) {
    if(pending.size>=64) { missed++; return; }
    const task=work().catch(()=>{}).finally(()=>pending.delete(task));
    pending.add(task);
  }
  const begin=performance.now();
  // Open-loop arrivals. Missed work counts against the run even when the
  // remaining responses are fast. POST rates stay inside the real limiter.
  for(let i=0;i<seconds*rate;i++) {
    const delay=begin+i*1000/rate-performance.now();
    if(delay>0) await sleep(delay);
    if(delay < -1000) { missed++; continue; }
    const host=i%2?'peer':'core';
    const user=pool[i%pool.length];
    submit(()=>measure('session',()=>session(user,host)));
    if(i%(interval*rate)===0) {
      const host=(state.cursor??0)%2?'core':'peer';
      const who=pool[(state.cursor??0)%pool.length];
      state.cursor=(state.cursor??0)+1;
      submit(()=>measure('endToEnd',async()=>{
        let token;
        await measure('password',async()=>{
          const login=await api('login',credentials(who),undefined,host);
          token=login.data.challenge;
          requireResult(token && login.data.mfa && !login.cookie,'Expected challenge');
        });
        await measure('factor',async()=>{
          const code=who.started?totp(who.secret):who.codes[0];
          const login=await api('login/confirm',{token,code},undefined,host);
          requireResult(login.cookie && login.data.signedIn,'Expected session');
          who.started=true;
          who.cookie=login.cookie;
          logins++;
        });
      }));
    }
    if(i%(2*interval*rate)===0) {
      const host=(state.reset??0)%2?'core':'peer';
      const who=pool[(state.reset??0)%pool.length];
      state.reset=(state.reset??0)+1;
      submit(()=>measure('reset',async()=>{
        await api('forgot-password',{email:who.email},undefined,host);
        requests++;
      }));
    }
  }
  await Promise.all(pending);
  await sleep(Math.max(0,begin+seconds*1000-performance.now()));
  save();
  console.log(JSON.stringify({...metrics,missed,logins,requests}));
} else if(mode==='changes') {
  await api('login',credentials(known,known.codes[0]));
  await api('logout-all',{},known.cookie);
  await admin('revoke-all',{},state.owner.cookie);
} else if(mode==='peer') {
  await session(known,'peer');
} else if(mode==='outage') {
  await api('me',undefined,known.cookie,'core',503);
  await api('login',credentials(known),'','core',503);
} else if(mode==='healthy') {
  await session(known,'core');
  await session(known,'peer');
} else if(mode==='restored') {
  for(const u of [known,disabled,removed]) await api('me',undefined,u.cookie,'core',401);
  for(const u of [known,disabled,removed]) await api('login',credentials(u,u.codes[0]),'','core',401);
  await api('reset-password',{token:'fixture-reset',password:randomUUID()},'','core',400);
  await admin('me',undefined,state.owner.cookie,401);
  await admin('recover',{ticket:'stale-ticket',code:'invalid'},'',401);
  await api('login',credentials(disabled,totp(disabled.secret,1)),'','core',401);
  const login=await api('login',credentials(known,totp(known.secret,1)));
  await session({...known,cookie:login.cookie},'peer');
  const owner=await admin('login',{password:state.owner.password,code:totp(state.owner.secret,1)});
  requireResult((await admin('me',undefined,owner.cookie)).data.id===state.owner.id,'Owner mismatch');
} else throw Error('Unknown mode');
