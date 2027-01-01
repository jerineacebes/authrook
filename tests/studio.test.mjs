import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as tick} from 'node:timers/promises';
import {JSDOM} from 'jsdom';
// React detects DOM input support when the renderer is imported.
const fixture = new JSDOM();
globalThis.window=fixture.window;
globalThis.document=fixture.window.document;
const {mount}=await import('../src/admin/dashboard/studio.tsx');
fixture.window.close();
delete globalThis.document;
delete globalThis.window;

const html=readFileSync(new URL('../src/admin/dashboard/index.html',import.meta.url),'utf8');
const response=(data,status=200,session=owner)=>Response.json({data,session},{status,headers:{'Retry-After':'15'}});
const owner={recent:true,role:'owner',project:'https://private.example.test',expiresIn:599};
const fixtures={
  overview:{users:235,sessions:23,mfa:200,hours:Array.from({length:24},(_,i)=>({
    at:new Date(Date.UTC(2026,0,1,i)).toISOString(),success:i,denied:0
  }))},
  audit:{items:[{id:'1',action:'admin_login',actor:'studio',outcome:'success'}]},
  health:{alerts:['backup_unknown'],status:'degraded',mail:{queued:0,leased:1,retry:2,accepted:4,failed:0}},
  users:{items:[{email:'<b>private</b>@example.test',verifiedAt:'2025-03-12',mfa:true}],next:'second'},
  sessions:{items:[]}, policy:{mfa_mode:'required',registration_open:false,password_min_chars:18,login_limit:5,session_seconds:300,revision:2},
  'users?after=second':{items:[{email:'second@example.test'}]}
};
fixtures.dashboard={overview:fixtures.overview,health:fixtures.health,audit:fixtures.audit};
function setup(t,route='',override=()=>{}) {
  const {window:w}=new JSDOM(html,{url:'https://studio.test/#'+route});
  globalThis.window=w;
  globalThis.document=w.document;
  t.after(()=>{w.close(); delete globalThis.window; delete globalThis.document;});
  const doc=w.document, calls=[], messages=[];
  let hidden=false, channel;
  Object.defineProperty(doc,'hidden',{get:()=>hidden});
  w.scrollTo=()=>{};
  w.BroadcastChannel=class {
    constructor(){channel=this;}
    postMessage(value){messages.push(value);}
  };
  const $=selector=>doc.querySelector(selector);
  const text=()=>doc.body.textContent;
  const start=mount(w,async (uri,options)=>{
    assert.match(uri,/^\/api\/admin\//);
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    const path=uri.slice('/api/admin/'.length);
    calls.push(path);
    return override(path,options) ?? response(fixtures[path]);
  });
  return {w,$,text,start,calls,messages,channel,
    visibility(value){hidden=value;doc.dispatchEvent(new w.Event('visibilitychange'));},
    async go(route){
      w.history.replaceState(null,'','#'+route);
      w.dispatchEvent(new w.Event('hashchange'));
      await tick();
    },
    async click(selector){$(selector).click();await tick();},
    async submit(){
      $('#password').value='test passphrase';
      $('#code').value='012345';
      $('#login').requestSubmit();
      await tick();
    }
  };
}

test('private sign-in, loading, dashboard controls, session isolation and logout',async t=>{
  let signed=false, submitted;
  const ui=setup(t,'',(path,options)=>{
    if(path==='dashboard'&&!signed) return response(null,401);
    if(path==='login'){submitted=JSON.parse(options.body);signed=true;return response({role:'owner'});}
    if(path==='logout'){signed=false;return response(true);}
  });
  assert.match(ui.text(),/Checking session/);
  await ui.start;
  assert.deepEqual(ui.calls,['dashboard']);
  for(const tone of ['light','dark']) {
    const logo=ui.$('.brand .'+tone+'-logo');
    assert.equal(logo.alt,'AuthRook');
    assert.equal(logo.getAttribute('src'),'/authrook-'+(tone==='light'?'black':'white')+'.svg');
  }
  assert.ok(ui.$('#password') && ui.$('#code'));
  await ui.click('[data-action=show]');
  assert.equal(ui.$('#password').type,'text');
  await ui.submit();
  assert.deepEqual(submitted,{password:'test passphrase',code:'012345'});
  assert.deepEqual(ui.calls,['dashboard','login','dashboard']);
  assert.match(ui.text(),/Project overview/);
  assert.equal(ui.$('.metric strong').textContent,'235');
  assert.equal(ui.w.document.querySelectorAll('.bar').length,24);
  await ui.click('[data-theme=Dark]');
  assert.equal(ui.w.document.documentElement.dataset.appearance,'Dark');
  await ui.click('[data-action=menu]');
  assert.ok(ui.$('.layout.open'));
  await ui.click('[data-action=logout]');
  assert.equal(signed,false);
  assert.deepEqual(ui.messages,['clear']);
  assert.ok(ui.$('#login'));
  assert.doesNotMatch(ui.text(),/private|235|Project overview|test passphrase/);
  assert.equal(ui.w.localStorage.length+ui.w.sessionStorage.length,0);
  await ui.go('users');
  assert.equal(ui.calls.at(-1),'logout');
});

test('navigation renders read-only API data safely and resets cursors',async t=>{
  const ui=setup(t,'users');
  await ui.start;
  assert.deepEqual(ui.calls,['users']);
  const sidebar=ui.$('#sidebar');
  assert.equal(ui.$('td').textContent,'<b>private</b>@example.test');
  assert.equal(ui.$('td b'),null);
  await ui.click('[data-action=next]');
  assert.equal(ui.calls.at(-1),'users?after=second');
  assert.match(ui.text(),/second@example/);
  await ui.click('[data-action=prev]');
  assert.match(ui.text(),/Page 1/);
  for(const [route,match] of [['sessions',/No active sessions/],['audit',/Admin login/],
      ['policy',/Minimum password length/],['health',/Backup unknown/],['constructor',/Project overview/]]) {
    await ui.go(route);
    assert.match(ui.text(),match);
    assert.ok(ui.$('nav [aria-current=page]'));
    assert.equal(ui.$('#sidebar'),sidebar);
  }
});

test('a late session response cannot repopulate the DOM after logout',async t=>{
  let release, signal;
  const ui=setup(t,'users',(path,options)=>{
    if(path==='sessions'){
      signal=options.signal;
      return new Promise(resolve=>{release=resolve;});
    }
    if(path==='logout') return response(true);
  });
  await ui.start;
  await ui.go('sessions');
  await ui.click('[data-action=logout]');
  assert.ok(signal.aborted);
  release(response({items:[{userId:'private-user'}]}));
  await tick();
  assert.ok(ui.$('#login'));
  assert.doesNotMatch(ui.text(),/private/);
});

test('network failure clears data, retries and distinguishes unconfirmed logout',async t=>{
  let offline=false;
  const ui=setup(t,'users',path=>{
    if(offline) throw Error('sensitive error');
    if(path==='logout') return response(null,401);
  });
  await ui.start;
  offline=true;
  await ui.click('[data-action=refresh]');
  assert.match(ui.text(),/unavailable/);
  assert.doesNotMatch(ui.text(),/private\.example|@example|sensitive error/);
  offline=false;
  await ui.click('[data-action=retry]');
  offline=true;
  await ui.click('[data-action=logout]');
  assert.match(ui.text(),/Sign-out not confirmed/);
  assert.doesNotMatch(ui.text(),/private/);
  offline=false;
  await ui.click('[data-action=logout]');
  assert.ok(ui.$('#login'));
});

test('hidden tabs discard records and revalidate on return, without idle polling',async t=>{
  let revoked=false;
  const ui=setup(t,'users',path=>path==='users'&&revoked?response(null,401):undefined);
  await ui.start;
  ui.visibility(true);
  assert.doesNotMatch(ui.text(),/private/);
  revoked=true;
  ui.visibility(false);
  await tick();
  assert.deepEqual(ui.calls,['users','users']);
  assert.match(ui.text(),/session ended/);
});

test('cross-tab sign-out clears records, including during history restoration',async t=>{
  const ui=setup(t,'users');
  await ui.start;
  ui.w.dispatchEvent(new ui.w.Event('pagehide'));
  assert.doesNotMatch(ui.text(),/private/);
  ui.w.dispatchEvent(new ui.w.PageTransitionEvent('pageshow',{persisted:true}));
  ui.channel.onmessage({data:'clear'});
  await tick();
  assert.ok(ui.$('#login'));
  assert.doesNotMatch(ui.text(),/private/);
});

test('expired sessions clear at the server deadline and on API denial',async t=>{
  for(const denied of [true,false]) {
    const ui=setup(t,'users',path=>{
      if(!denied && path==='users') return response(fixtures.users,200,{...owner,expiresIn:0.05});
      if(denied && path==='users') return response(null,401);
    });
    await ui.start;
    if(!denied) await new Promise(resolve=>setTimeout(resolve,80));
    assert.doesNotMatch(ui.text(),/private/);
    assert.ok(ui.$('#login'));
  }
});

test('invalid sign-in and throttling discard both proofs and honor Retry-After',async t=>{
  let status=401;
  const ui=setup(t,'',path=>response(null,path==='dashboard'?401:status));
  await ui.start;
  await ui.submit();
  assert.match(ui.text(),/fresh authenticator/);
  assert.equal(ui.$('#password').value+ui.$('#code').value,'');
  status=429;
  await ui.submit();
  assert.match(ui.text(),/15 seconds/);
  assert.ok(ui.$('button[type=submit]').disabled);
});

test('a malformed owner response fails closed before rendering project data',async t=>{
  const ui=setup(t,'users',()=>response(fixtures.users,200,{...owner,role:'user'}));
  await ui.start;
  assert.deepEqual(ui.calls,['users']);
  assert.match(ui.text(),/Studio is unavailable/);
  assert.ok(!ui.$('nav') && !ui.$('table'));
});

test('hourly chart, menu keyboard control and empty activity use real data',async t=>{
  let empty=false;
  const ui=setup(t,'overview',path=>{
    if(path==='dashboard' && empty) return response({...fixtures.dashboard,overview:{...fixtures.overview,
      hours:fixtures.overview.hours.map(hour=>({...hour,success:0}))}});
  });
  await ui.start;
  assert.equal(ui.$('.legend strong').textContent,'276');
  ui.$('.bar').dispatchEvent(new ui.w.Event('focusin',{bubbles:true}));
  assert.match(ui.$('.activity .panel-head').textContent,/0 successful, 0 denied/);
  await ui.click('[data-action=menu]');
  ui.$('nav').dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(ui.$('[data-action=menu]').getAttribute('aria-expanded'),'false');
  empty=true;
  await ui.click('[data-action=refresh]');
  assert.equal(ui.$('.legend strong').textContent,'0');
  assert.match(ui.text(),/No sign-in attempts/);
});

test('failed dashboard reads discard all project information',async t=>{
  let offline=false;
  const ui=setup(t,'overview',path=>{
    if(offline && path==='dashboard') return response({message:'sensitive server error'},503);
  });
  await ui.start;
  assert.match(ui.text(),/private.example.test/);
  offline=true;
  await ui.click('[data-action=refresh]');
  assert.match(ui.text(),/Studio is unavailable/);
  assert.doesNotMatch(ui.text(),/private\.example|sensitive server error|Admin login|235/);
  assert.ok(!ui.$('.layout'));
});

const userId='0ac5ad2b-e433-402f-bfce-d58f631ac428';
const otherId='7ff3c441-af29-4522-a261-f068002ce086';
const sessionId='531880d4-560a-46f2-af43-3957944659ea';
const email='owner@example.test';
const profilePath='users/'+userId;
const scoped='profiles/'+userId;
const user={id:userId,email,revision:7,mfa:true,verifiedAt:'2025-01-01',createdAt:'2025-01-01',disabledAt:null};
const session={id:sessionId,userId,createdAt:'2025-02-01',expiresAt:'2025-02-02',mfa:true};
const receipt={changed:true,eventId:'9007199254740999'};

function management(t,route='users',override=()=>{}) {
  const writes=[];
  const ui=setup(t,route,(path,opts)=>{
    const body=opts.body && JSON.parse(opts.body);
    if(body) writes.push({path,body});
    const custom=override(path,body);
    if(custom!==undefined) return custom;
    if(path==='users') return response({items:[user]});
    if(path===scoped || path==='profiles/search') return response({user,sessions:{items:[session]}});
    if(path==='sessions') return response({items:[session]});
    if(path.startsWith(profilePath+'/')) return response(receipt);
  });
  return {...ui,writes,
    async search(term) {
      ui.$('#search input').value=term;
      ui.$('#search').requestSubmit();
      await tick();
    },
    async confirm(value) {
      if(value!==undefined) {
        ui.$('#confirmation').value=value;
        ui.$('#confirmation').dispatchEvent(new ui.w.Event('input',{bubbles:true}));
      }
      await ui.click('#confirm [type=submit]');
    },
    async verify() {
      ui.$('#password').value='synthetic proof';
      ui.$('#code').value='012345';
      ui.$('#verify').requestSubmit();
      await tick();
    }
  };
}

test('exact search keeps addresses private, handles misses and loads the right sessions',async t=>{
  const ui=management(t,'users',(path,body)=>{
    if(path==='profiles/search' && body.email==='missing@example.test') return response(null,404);
  });
  await ui.start;
  await ui.search('invalid');
  assert.match(ui.text(),/complete email/);
  assert.equal(ui.writes.length,0);
  await ui.search('missing@example.test');
  assert.match(ui.text(),/No account matches/);
  await ui.search(' OWNER@example.test ');
  assert.deepEqual(ui.writes.at(-1),{path:'profiles/search',body:{email:'OWNER@example.test'}});
  assert.ok(!ui.calls.join('').includes('@'));
  assert.ok(!ui.w.location.href.includes('owner'));
  assert.equal(ui.calls.at(-1),'profiles/search');
  assert.match(ui.text(),/Email verification/);
  assert.match(ui.text(),/Enrolled/);
  assert.match(ui.text(),new RegExp(sessionId));
  await ui.search(userId);
  assert.equal(ui.calls.at(-1),scoped);
  await ui.click('[data-action=back]');
  assert.equal(ui.$('td').textContent,email);
});

test('account actions use the displayed revision, refresh and show exact audit IDs',async t=>{
  let record={...user};
  const ui=management(t,'users',(path)=>{
    if(path===scoped) return response({user:record,sessions:{items:[session]}});
    if(path===profilePath+'/disable') record={...record,revision:8,disabledAt:'2026-01-01'};
    if(path===profilePath+'/reactivate') record={...record,revision:9,disabledAt:null};
  });
  await ui.start;
  await ui.click('[data-user]');
  for(const [action,revision] of [['request-reset',7],['disable',7],['reactivate',8],
    ['revoke-sessions',9],['revoke-credentials',9]]) {
    const before=ui.writes.length;
    await ui.click('[data-change="'+action+'"]');
    assert.equal(ui.writes.length,before);
    assert.ok(ui.$('#confirm').textContent.includes(email) && ui.text().includes(userId));
    await ui.confirm();
    assert.deepEqual(ui.writes.at(-1),{path:profilePath+'/'+action,body:{revision}});
    assert.equal(ui.writes.length,before+1);
    assert.match(ui.text(),/Audit event #9007199254740999/);
    if(action==='request-reset') assert.match(ui.text(),/queued/);
    if(action==='disable') {
      assert.equal(ui.$('[data-change="request-reset"]'),null);
      assert.equal(ui.$('[data-change="disable"]'),null);
    }
  }
});

test('deletion requires exact typing, supports cancellation and removes the profile',async t=>{
  let deleted=false;
  const ui=management(t,'users',path=>{
    if(path===profilePath+'/delete') deleted=true;
    if(path==='users' && deleted) return response({items:[]});
  });
  await ui.start;
  await ui.click('[data-user]');
  await ui.click('[data-change=delete]');
  assert.equal(ui.$('#confirm .commit').disabled,true);
  await ui.confirm('another@example.test');
  ui.$('#confirm').requestSubmit();
  assert.equal(ui.writes.length,0);
  await ui.click('[data-action=cancel]');
  await ui.click('[data-change=delete]');
  await ui.confirm(email);
  assert.deepEqual(ui.writes,[{path:profilePath+'/delete',body:{revision:7,confirm:userId}}]);
  assert.match(ui.text(),/permanently deleted/);
  assert.ok(!ui.text().includes(email) && !ui.text().includes(userId));
  assert.equal(ui.calls.at(-1),'users');
});

test('revoke one session from either list binds both identifiers to the reviewed account',async t=>{
  for(const route of ['users','sessions']) {
    let revoked=false;
    const ui=management(t,route,path=>{
      if(path===profilePath+'/revoke-session') revoked=true;
      if(revoked && path===scoped) return response({user,sessions:{items:[]}});
    });
    await ui.start;
    if(route==='users') await ui.click('[data-user]');
    await ui.click('[data-change="revoke-session"]');
    assert.ok(ui.text().includes(sessionId) && ui.text().includes(email));
    await ui.confirm();
    assert.deepEqual(ui.writes,[{path:profilePath+'/revoke-session',body:{revision:7,sessionId}}]);
    assert.match(ui.text(),/No active sessions/);
  }
});

test('scoped pagination is independent of the user list and refuses mismatched user IDs',async t=>{
  const ui=management(t,'users',path=>{
    if(path==='users') return response({items:[user],next:otherId});
    if(path==='users?after='+otherId) return response({items:[user]});
    if(path===scoped) return response({user,sessions:{items:[session],next:sessionId}});
    if(path===scoped+'?after='+sessionId) return response({user,sessions:{items:[{...session,id:otherId}]}});
  });
  await ui.start;
  await ui.click('[data-action=next]');
  await ui.click('[data-user]');
  await ui.click('[data-action=next]');
  assert.equal(ui.calls.at(-1),scoped+'?after='+sessionId);
  assert.ok(ui.text().includes(otherId));
  await ui.click('[data-action=back]');
  assert.equal(ui.calls.at(-1),'users?after='+otherId);
  const wrong=management(t,'users',path=>path===scoped?response({user,sessions:{items:[{...session,userId:otherId}]}}):undefined);
  await wrong.start;
  await wrong.click('[data-user]');
  assert.match(wrong.text(),/unavailable/);
  assert.equal(wrong.$('[data-change]'),null);
});

test('recent proof is required up front and on a server challenge, with no automatic replay',async t=>{
  for(const challenge of [true,false]) {
    let recent=challenge, verified=false;
    const ui=management(t,'users',path=>{
      if(path===scoped) return response({user,sessions:{items:[session]}},200,{...owner,recent});
      if(path===profilePath+'/delete' && !verified) {
        return Response.json({code:'recent_auth_required'},{status:403});
      }
      if(path==='reauthenticate') {
        recent=verified=true;
        return response({...owner,recent});
      }
    });
    await ui.start;
    await ui.click('[data-user]');
    await ui.click('[data-change=delete]');
    if(challenge) await ui.confirm(email);
    assert.ok(ui.$('#verify'));
    assert.ok(!ui.text().includes(email));
    const attempts=ui.writes.length;
    assert.equal(attempts,challenge?1:0);
    await ui.verify();
    assert.equal(ui.writes.length,attempts+1);
    assert.deepEqual(ui.writes.at(-1),{path:'reauthenticate',body:{password:'synthetic proof',code:'012345'}});
    assert.ok(!ui.$('#confirm'));
    assert.match(ui.text(),/Identity verified/);
    assert.deepEqual(ui.calls.slice(-2),['reauthenticate',scoped]);
    await ui.click('[data-change=delete]');
    assert.equal(ui.$('#confirmation').value,'');
    assert.equal(ui.$('#confirm .commit').disabled,true);
  }
});

test('stale revisions reload by original ID without replay, even after an address is reused',async t=>{
  for(const removed of [true,false]) {
    let stale=false;
    const ui=management(t,'users',path=>{
      if(path===profilePath+'/disable') {stale=true;return response(null,409);}
      if(stale && path===scoped) return removed?response(null,404):
        response({user:{...user,revision:8,disabledAt:'2026-03-15'},sessions:{items:[]}});
      if(stale && path==='users') return response({items:[{...user,id:otherId}]});
    });
    await ui.start;
    await ui.search(email);
    await ui.click('[data-change=disable]');
    await ui.confirm();
    assert.match(ui.text(),/account changed/);
    assert.deepEqual(ui.writes.map(w=>w.path),['profiles/search',profilePath+'/disable']);
    if(removed) {
      assert.match(ui.text(),/no longer available/);
      assert.equal(ui.$('[data-change]'),null);
    } else {
      assert.ok(ui.$('[data-change=reactivate]'));
    }
  }
});

test('expired sessions, unknown write outcomes and no-op resets never report a new receipt',async t=>{
  for(const status of [401,403,404,429,503,'lost','invalid','pending']) {
    const ui=management(t,'users',path=>{
      if(path!==profilePath+'/request-reset') return;
      if(status==='lost') throw new Error('sensitive details');
      if(status==='invalid') return response({changed:true,eventId:null});
      if(status==='pending') return response({changed:false,eventId:null});
      return response(null,status);
    });
    await ui.start;
    await ui.click('[data-user]');
    await ui.click('[data-change="request-reset"]');
    await ui.confirm();
    assert.equal(ui.writes.length,1);
    assert.doesNotMatch(ui.text(),/Audit event #|sensitive details|reset queued/);
    if(status===401) {
      assert.ok(ui.$('#login') && !ui.text().includes(email));
    } else if(status===403) {
      assert.match(ui.text(),/refused/);
      assert.equal(ui.$('#verify'),null);
    } else if(status===404) assert.match(ui.text(),/no longer available/);
    else if(status===429) assert.match(ui.text(),/Wait 15 seconds/);
    else if(status==='pending') assert.match(ui.text(),/already pending/);
    else assert.match(ui.text(),/Change not confirmed/);
  }
});

test('late account responses and superseded search cannot restore controls on another page',async t=>{
  let release;
  const ui=management(t,'sessions',path=>{
    if(path==='profiles/search') return new Promise(resolve=>{release=resolve;});
  });
  await ui.start;
  await ui.search(email);
  await ui.go('policy');
  release(response({user,sessions:{items:[]}}));
  await tick();
  assert.match(ui.text(),/Authentication policy/);
  assert.ok(!ui.$('[data-change]') && !ui.text().includes(email));
});

test('an in-flight account change can only submit once, and revocation clears late results',async t=>{
  let release;
  const ui=management(t,'users',path=>{
    if(path===profilePath+'/disable') return new Promise(resolve=>{release=resolve;});
  });
  await ui.start;
  await ui.click('[data-user]');
  await ui.click('[data-change=disable]');
  const form=ui.$('#confirm');
  form.requestSubmit();
  form.dispatchEvent(new ui.w.Event('submit',{bubbles:true,cancelable:true}));
  assert.equal(ui.writes.length,1);
  assert.match(ui.text(),/Applying change/);
  ui.channel.onmessage({data:'clear'});
  release(response(receipt));
  await tick();
  assert.ok(ui.$('#login'));
  assert.doesNotMatch(ui.text(),/Account disabled|Audit event/);
  assert.ok(!ui.text().includes(email));
});

test('reauthentication failure discards private state and does not continue the action',async t=>{
  const ui=management(t,'users',path=>{
    if(path===scoped) return response({user,sessions:{items:[]}},200,{...owner,recent:false});
    if(path==='reauthenticate') return response(null,401);
  });
  await ui.start;
  await ui.click('[data-user]');
  await ui.click('[data-change="revoke-credentials"]');
  await ui.verify();
  assert.equal(ui.writes.length,1);
  assert.equal(ui.writes[0].path,'reauthenticate');
  assert.ok(ui.$('#login') && !ui.text().includes(email));
});

const mailConfig={
  paths:{signup:['/activate','/welcome'],reset:['/reset']},
  templates:{
    signup:{revision:1,subject:'Verify email',body:'Hello\n{{link}}',path:''},
    reset:{revision:4,subject:'Reset password',body:'Reset here.\n{{link}}',path:''}
  },
  mail:{pending:5,retry:1,unreadable:0,oldestSeconds:23},
  delivery:{workerOnline:true,testEnabled:true,recent:true,lastResult:'accepted',lastAttempt:'2026-01-01'}
};
test('policy review submits only changes, warns about closure and reloads the revision',async t=>{
  let policy={...fixtures.policy,registration_open:true};
  const ui=management(t,'policy',(path,body)=>{
    if(path!=='policy') return;
    if(body) policy={...policy,...body,revision:3};
    return response(policy);
  });
  await ui.start;
  const fields=ui.$('#policy').elements;
  fields.mfa_mode.value='disabled';
  fields.registration_open.checked=false;
  fields.password_min_chars.value='20';
  fields.session_seconds.value='900';
  await ui.click('#policy .commit');
  assert.match(ui.text(),/including enrolled users/);
  assert.match(ui.text(),/invalidate all pending signup links/);
  assert.match(ui.text(),/18 → 20/);
  assert.equal(ui.writes.length,0);
  await ui.confirm();
  assert.deepEqual(ui.writes,[{path:'policy',body:{revision:2,mfa_mode:'disabled',registration_open:false,password_min_chars:20,session_seconds:900}}]);
  assert.match(ui.text(),/Saved revision 3/);
  assert.equal(ui.$('#policy').elements.registration_open.checked,false);
});

test('invalid limits and stale policies cannot overwrite a concurrent change',async t=>{
  let policy=fixtures.policy;
  const ui=management(t,'policy',(path,body)=>{
    if(path!=='policy') return;
    if(!body) return response(policy);
    policy={...policy,revision:3,login_limit:9};
    return response(null,409);
  });
  await ui.start;
  await ui.click('#policy .commit');
  assert.match(ui.text(),/No policy changes/);
  const inputs=ui.$('#policy').elements;
  for(const [key,bad] of [['login_limit',13],['session_seconds',299],['password_min_chars',14]]) {
    inputs[key].value=String(bad);
    await ui.click('#policy .commit');
    assert.ok(!ui.$('#confirm'));
    inputs[key].value=String(policy[key]);
  }
  inputs.login_limit.value='6';
  await ui.click('#policy .commit');
  await ui.confirm();
  assert.match(ui.text(),/Settings changed/);
  assert.equal(ui.$('#policy').elements.login_limit.value,'9');
  assert.deepEqual(ui.writes,[{path:'policy',body:{revision:2,login_limit:6}}]);
});

test('email template review uses an approved path, safe preview and exact revision',async t=>{
  let saved=structuredClone(mailConfig);
  const ui=management(t,'email',(path,body)=>{
    if(path!=='email') return;
    if(!body) return response(saved);
    saved.templates.signup={...body.template,path:body.path,revision:2};
    return response({revision:2});
  });
  await ui.start;
  assert.match(ui.text(),/Relay accepted/);
  const fields=ui.$('#signup').elements;
  fields.destination.value='/welcome';
  fields.subject.value='Welcome';
  fields.body.value='Confirm your email.\n\n{{link}}';
  await ui.click('[data-test=signup]');
  assert.match(ui.text(),/Save or discard/);
  await ui.click('#signup .commit');
  assert.match(ui.$('.preview').textContent,/https:\/\/private\.example\.test\/welcome#studio-test/);
  assert.equal(ui.writes.length,0);
  await ui.confirm();
  assert.deepEqual(ui.writes,[{path:'email',body:{kind:'signup',path:'/welcome',revision:1,
    template:{subject:'Welcome',body:'Confirm your email.\n\n{{link}}'}}}]);
  assert.match(ui.text(),/Saved revision 2/);
  assert.equal(ui.$('#reset').elements.subject.value,'Reset password');
});

test('invalid and untrusted templates never become HTML or submit',async t=>{
  const draft=structuredClone(mailConfig);
  draft.templates.reset.body='</textarea><img src=x>\n{{link}}';
  const ui=management(t,'email',path=>path==='email'?response(draft):undefined);
  await ui.start;
  assert.equal(ui.$('#reset img'),null);
  for(const body of ['missing','{{link}}\n{{link}}','{{link}}#token','{{link}}\nhttps://external.test','<script>\n{{link}}','é'.repeat(650)+'\n{{link}}']) {
    ui.$('#reset textarea').value=body;
    await ui.click('#reset .commit');
    assert.match(ui.text(),/plain text and a single/);
    assert.ok(!ui.$('#confirm'));
  }
  assert.deepEqual(ui.writes,[]);
});

test('test sends use only saved template identifiers and distinguish queue from acceptance',async t=>{
  const data=structuredClone(mailConfig);
  const ui=management(t,'email',path=>{
    if(path==='email') return response(data);
    if(path==='email/test') {
      Object.assign(data.delivery,{testState:'queued',testAt:'2026-01-01',testKind:'reset',testRevision:4,retryAfter:60});
      return response({queued:true});
    }
  });
  await ui.start;
  await ui.click('[data-test=reset]');
  assert.match(ui.text(),/synthetic message/);
  await ui.confirm();
  assert.deepEqual(ui.writes,[{path:'email/test',body:{kind:'reset',revision:4}}]);
  assert.match(ui.text(),/Test queued/);
  assert.ok(ui.$('[data-test=signup]').disabled);
  data.delivery.workerOnline=false;
  await ui.click('[data-action=refresh]');
  assert.match(ui.text(),/Worker offline/);
});

test('settings require MFA before editing and never auto-submit after a challenge',async t=>{
  let recent=false;
  const ui=management(t,'email',(path,body)=>{
    if(path==='reauthenticate') {recent=true;return response(owner);}
    if(path==='email' && !body) return response(mailConfig,200,{...owner,recent});
    if(path==='email/test') return Response.json({code:'recent_auth_required'},{status:403});
  });
  await ui.start;
  assert.ok(ui.$('#signup fieldset').disabled);
  await ui.click('[data-action=verify-settings]');
  await ui.verify();
  assert.ok(!ui.$('#signup fieldset').disabled);
  await ui.click('[data-test=signup]');
  await ui.confirm();
  await ui.verify();
  assert.deepEqual(ui.writes.map(w=>w.path),['reauthenticate','email/test','reauthenticate']);
  assert.ok(ui.$('#signup') && !ui.$('#confirm'));
});

const observedAt='2026-01-02T12:30:00Z';
const auditId='9007199254740993';
const policyEvent={
  id:auditId,at:observedAt,subject:null,action:'policy_updated',outcome:'success',actor:'operator',
  operator:'<img src=x onerror=bad()>',before:{revision:2,registration_open:true,secret:'private_marker'},
  after:{revision:3,registration_open:false,secret:'hidden_value'},token:'private_token'
};

test('audit filters apply across pages, preserve decimal IDs and reset on navigation',async t=>{
  const query='audit?hours=168&actor=core&outcome=denied&action=login_failed&subject='+userId;
  const event={id:auditId,subject:userId,at:observedAt,actor:'core',action:'login_failed',outcome:'denied'};
  const ui=setup(t,'audit',path=>{
    if(path===query) return response({items:[event],next:auditId});
    if(path===query+'&before='+auditId) return response({items:[{...event,id:'23'}],next:null});
    if(path==='audit?id='+auditId) return response({items:[policyEvent],next:null});
  });
  await ui.start;
  const form=ui.$('#audit-filters');
  // Named fields can shadow form.id in the DOM.
  Object.defineProperty(form,'id',{value:form.elements.namedItem('id')});
  for(const [key,value] of new URLSearchParams(query.slice(6))) form.elements.namedItem(key).value=value;
  form.requestSubmit();
  await tick();
  assert.equal(ui.calls.at(-1),query);
  assert.equal(ui.w.location.hash,'#audit');
  assert.match(ui.text(),/repeated denials/);
  await ui.click('[data-action=next]');
  assert.equal(ui.calls.at(-1),query+'&before='+auditId);
  assert.equal(ui.$('[name=subject]').value,userId);
  assert.ok(ui.$('[data-action=next]').disabled);
  await ui.click('[data-action=prev]');
  assert.equal(ui.calls.at(-1),query);
  await ui.click('[data-action=refresh]');
  assert.equal(ui.calls.at(-1),query);
  await ui.click('[data-action=reset-filters]');
  assert.equal(ui.calls.at(-1),'audit');
  ui.$('[name=id]').value=auditId;
  ui.$('#audit-filters').requestSubmit();
  await tick();
  assert.equal(ui.calls.at(-1),'audit?id='+auditId);
  await ui.click('details.event summary');
  assert.ok(ui.$('details.event').open);
  assert.ok(ui.text().includes(policyEvent.operator));
  assert.equal(ui.$('.inspection img'),null);
  assert.match(ui.text(),/UTC/);
  assert.match(ui.$('.inspection table').textContent,/Registrationtruefalse/);
  assert.doesNotMatch(ui.text(),/private_marker|hidden_value|private_token/);
  await ui.go('health');
  await ui.go('audit');
  assert.equal(ui.calls.at(-1),'audit');
  assert.equal(ui.w.localStorage.length+ui.w.sessionStorage.length,0);
});

test('invalid audit queries stay local and empty results can be cleared',async t=>{
  const ui=setup(t,'audit',path=>path==='audit?actor=operator'?response({items:[],next:null}):undefined);
  await ui.start;
  const form=ui.$('#audit-filters');
  for(const [name,value] of [['subject','email@example.test'],['action','not valid'],['id','9223372036854775808'],['id','0']]) {
    const field=form.elements.namedItem(name);
    field.value=value;
    form.requestSubmit();
    await tick();
    assert.ok(ui.$('#audit-filters [role=alert]').textContent);
    assert.equal(ui.w.document.activeElement,field);
    field.value='';
  }
  assert.deepEqual(ui.calls,['audit']);
  form.elements.actor.value='operator';
  form.requestSubmit();
  await tick();
  assert.match(ui.text(),/No events match/);
  assert.ok(ui.$('[data-action=next]').disabled);
  await ui.click('[data-action=reset-filters]');
  assert.match(ui.text(),/Admin login/);
});

const queued={
  observedAt,alerts:['mail_backlog','worker_stale','relay_failed'],pending:4,queued:1,leased:1,retry:2,accepted:5,failed:4,
  workerLastSeen:observedAt,resetRequests:1,oldestResetSeconds:15,oldestSeconds:125,unreadable:0,
  delivery:{lastResult:'transient',recent:true,lastAttempt:observedAt,testEnabled:true,testState:'unknown',testAt:observedAt},
  byKind:{signup:{queued:1,leased:1,retry:2,accepted:5,oldestSeconds:125,invalid:1,expired:1,permanent:1,exhausted:1,
    maxAttempts:3,nextRetry:observedAt,due:1,cancelled:0}},recipient:'private_marker',sealed:'private_token'
};

test('delivery drill-down shows backoff, terminal reasons and recovery without recipient data',async t=>{
  let data=queued;
  const ui=setup(t,'mail',path=>path==='mail'?response(data):undefined);
  await ui.start;
  assert.equal(ui.$('nav [aria-current]').hash,'#mail');
  assert.match(ui.text(),/2m 5s/);
  assert.match(ui.text(),/Temporary failure/);
  assert.match(ui.text(),/Worker heartbeat missing/);
  assert.doesNotMatch(ui.text(),/private_marker|private_token/);
  await ui.click('.kind summary');
  assert.ok(ui.$('.kind').open);
  assert.match(ui.$('.kind').textContent,/Retries due now1/);
  assert.match(ui.$('.kind').textContent,/2026-01-02 12:30:00.000 UTC/);
  assert.match(ui.text(),/Attempts exhausted1/);
  assert.match(ui.text(),/Permanent rejection1/);
  assert.match(ui.text(),/backoff/);
  assert.ok(ui.$('a[href="#email"]'));
  data={...queued,alerts:[],pending:0,queued:0,retry:0,leased:0,accepted:0,failed:0,byKind:{},
    delivery:{...queued.delivery,lastResult:'accepted'}};
  await ui.click('[data-action=refresh]');
  assert.match(ui.text(),/No active alerts/);
  assert.match(ui.text(),/No retained jobs/);
  assert.match(ui.text(),/Relay accepted/);
  assert.match(ui.text(),/does not guarantee inbox delivery/);
  assert.doesNotMatch(ui.text(),/Temporary failure|Worker heartbeat missing/);
  ui.visibility(true);
  assert.doesNotMatch(ui.text(),/SMTP relay|Relay accepted/);
});

test('health troubleshooting covers stale signals, capacity, backup status and session expiry',async t=>{
  let expired=false;
  const data={observedAt,database:'reachable',alerts:['backup_stale','mail_unreadable','clock_drift','core_stale'],
    mail:queued,delivery:queued.delivery,backupAt:observedAt,backupAgeSeconds:90000,
    clockDriftMs:5010,poolWaitMs:0,cleanupLagSeconds:0,passwordSlotsAvailable:0};
  const ui=setup(t,'health',path=>path==='health'?response(data,expired?401:200):undefined);
  await ui.start;
  await ui.click('.diagnostics details summary');
  assert.ok(ui.$('.diagnostics details').open);
  assert.match(ui.text(),/scheduled backup/);
  assert.match(ui.text(),/1d 1h/);
  assert.match(ui.text(),/Restore the keys/);
  assert.match(ui.text(),/Password slots available0/);
  assert.match(ui.text(),/Temporary failure/);
  assert.ok(ui.$('main a[href="#mail"]'));
  expired=true;
  await ui.click('[data-action=refresh]');
  assert.ok(ui.$('#login'));
  assert.doesNotMatch(ui.text(),/Restore the keys|Backup overdue/);
});
