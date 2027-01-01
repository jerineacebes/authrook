import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { path, read, secret, write } from './project.js';
import { totp } from './totp.js';

// Only the explicitly enabled, project-local demo may create these identities.
// Never reset a password, re-enable a user or recreate a deleted account.
export async function seed(c,show=false) {
  if(!c.DEMO_PORT) throw Error('Samples are only available in a local --demo project.');
  const sdk=existsSync(new URL('local/sdk.mjs',import.meta.url))?'./local/sdk.mjs':'../client/index.js';
  const {createClient}=await import(sdk);
  const auth=createClient({fetch:(url,options)=>fetch('http://127.0.0.1:'+c.AUTH_PORT+url,{
    ...options,headers:{...options.headers,origin:c.PUBLIC_ORIGIN}
  })});
  const filename='samples.json';
  const state=existsSync(path(filename))?JSON.parse(read(filename)):{project:c.COMPOSE_PROJECT_NAME,users:{}};
  if(state.project!==c.COMPOSE_PROJECT_NAME) throw Error('Sample file belongs to another project.');
  const save=()=>write(filename,JSON.stringify(state,null,2)+'\n');
  for(const name of ['ada','kai']) {
    const email=name+'-'+state.project.slice(-8)+'@example.test';
    const user=state.users[email]??={password:secret()+secret()};
    if(user.done) continue;
    save();
    const resume=Boolean(user.pending || user.enrollment);
    if(resume) {
      // Interrupted setup needs fresh mailbox proof. Never persist an SDK grant.
      await auth.requestEnrollment({email});
    } else {
      if(!(await auth.getPolicy()).registrationOpen) throw Error('Registration closed. Sample creation stopped.');
      await auth.signUp({email});
    }
    const token=await proof(c,email,resume);
    const {enrollment}=await auth.verifyEmail({token,password:user.password});
    if(enrollment) {
      user.pending=true;
      delete user.enrollment;
      save();
      if(Date.now()%30000>27000) await sleep(3200);
      await auth.confirmEnrollment({code:totp(enrollment.secret,-1)});
      user.secret=enrollment.secret;
    }
    delete user.pending;
    user.done=true;
    delete user.enrollment;
    save();
  }
  if(!show) {
    console.log('Sample logins available. Run authrook samples in a private terminal.');
    return;
  }
  console.log('Private demo credentials. Codes change every 30 seconds and work once.');
  for(const [email,user] of Object.entries(state.users)) {
    console.log(email+'  '+user.password+(user.secret?'  '+totp(user.secret):''));
  }
}

async function proof(c,email,resume) {
  const base='http://127.0.0.1:'+c.MAIL_PORT+'/api/v1/';
  async function mail(endpoint) {
    const r=await fetch(base+endpoint,{redirect:'error',signal:AbortSignal.timeout(3000)});
    if(!r.ok) throw Error('Mailpit unavailable.');
    return r.json();
  }
  for(let i=0;i<50;i++) {
    const {messages}=await mail('messages');
    for(const m of messages.filter(m=>m.To[0].Address===email)) {
      const {Text}=await mail('message/'+encodeURIComponent(m.ID));
      const token=Text.split(c.PUBLIC_ORIGIN+'/verify-email#')[1]?.split(/\s/)[0];
      if(token && resume===token.startsWith('enroll.') && /^(?:enroll\.)?[\w-]{43}$/.test(token)) return token;
    }
    await sleep(300);
  }
  throw Error('No sample verification email. Inspect Mailpit and the local worker.');
}
