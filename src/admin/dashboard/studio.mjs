import * as monitoring from './monitoring.mjs';
import * as settings from './settings.mjs';
import * as accounts from './accounts.mjs';
import {routes, shell, overview, entrance, signIn, waiting, unavailable, icon} from './views.mjs';

async function request(fetch, signal, path, body) {
  const response = await fetch('/api/admin/'+path, {
    signal, credentials:'same-origin', mode:'same-origin', redirect:'error',
    cache:'no-store', referrerPolicy:'same-origin',
    ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {})
  });
  if (!response.ok) {
    const error = new Error('Studio request failed');
    error.status = response.status;
    error.retry = Number(response.headers.get('Retry-After'));
    if (response.status===403) error.code = (await response.json().catch(()=>null))?.code;
    throw error;
  }
  const result = await response.json();
  if (!result?.data) throw new Error('Invalid response');
  return result.data;
}

export function mount(win, fetch) {
  const doc = win.document, root = doc.getElementById('studio');
  const channel = win.BroadcastChannel && new win.BroadcastChannel('ferrulatch.studio');
  const currentRoute = () => {
    const key = win.location.hash.slice(1);
    return Object.hasOwn(routes,key) ? key : 'overview';
  };
  let active, deadline, expiry, state, project, route, appearance='System';
  let cursors=[], next, sessionPages=[], filters={};
  let detail, records, pendingChange, recent, verifyingId;
  const pages = () => detail ? sessionPages : cursors;
  const target = () => detail ? {id:detail.user.id} : null;
  const dark = win.matchMedia?.('(prefers-color-scheme: dark)');
  const applyTheme = () => {
    doc.documentElement.dataset.appearance = appearance==='System' ? (dark?.matches?'Dark':'Light') : appearance;
    for(const button of root.querySelectorAll('[data-theme]')) {
      button.setAttribute('aria-pressed',String(button.dataset.theme===appearance));
    }
  };
  dark?.addEventListener('change', applyTheme);
  function render(markup) {
    root.innerHTML = markup;
    applyTheme();
  }
  function cancel() {
    active?.abort();
    active = undefined;
    win.clearTimeout(deadline);
  }
  function clear() {
    cancel();
    win.clearTimeout(expiry);
    project = route = next = undefined;
    detail = records = pendingChange = recent = verifyingId = undefined;
    sessionPages = [];
    cursors = [];
    filters = {};
    root.replaceChildren();
  }
  function signedOut(message) {
    clear();
    state = 'signed-out';
    render(signIn(message));
  }
  function expire() {
    signedOut('Your session ended. Sign in again.');
  }
  // A superseded request may still finish, even after abort. Only its
  // initiating operation may commit the result to the current screen.
  async function run(work, failure) {
    cancel();
    const controller = active = new AbortController();
    deadline = win.setTimeout(()=>controller.abort(),12000);
    const get = (path, body) => request(fetch,controller.signal,path,body);
    try {
      const commit = await work(get);
      if(active===controller) {
        if(controller.signal.aborted) throw new Error('Timeout');
        commit();
      }
    } catch(error) {
      if(active===controller) failure(error);
    } finally {
      if(active===controller) cancel();
    }
  }
  function screen(content) {
    render(shell(project,route,content));
    root.querySelector('main').focus({preventScroll:true});
    win.scrollTo(0,0);
  }
  function load(reset=true, selection=null, banner='') {
    const returning = Boolean(project) || state==='authenticated';
    if (route!==currentRoute()) filters={};
    const pageRoute = route = currentRoute();
    if (reset) cursors=[];
    if (!selection?.page) sessionPages=[];
    const cursor = (selection ? sessionPages : cursors).at(-1);
    next = records = detail = pendingChange = verifyingId = undefined;
    state = 'loading';
    const pending = waiting('Loading '+routes[route].toLowerCase()+'…');
    render(project ? shell(project,route,banner+pending) : entrance(waiting('Checking session…')));
    return run(async get=>{
      const started = Date.now();
      const owner = await get('me');
      if(owner.role!=='owner' || typeof owner.project!=='string' || !Number.isFinite(owner.expiresIn)) {
        throw new Error('Invalid session');
      }
      const params = new URLSearchParams(pageRoute==='audit'?filters:{});
      if(cursor) params.set(pageRoute==='audit'?'before':'after',cursor);
      const query = params.toString() ? '?'+params : '';
      let result;
      if (selection) {
        result = await accounts.lookup(get, selection, cursor);
      } else if (pageRoute==='overview') {
        const [overview,health,audit] = await Promise.all([get('overview'),get('health'),get('audit')]);
        result = {overview,health,audit};
      } else {
        result = {[pageRoute]:await get(pageRoute+query)};
      }
      return ()=>{
        if(doc.hidden) {
          clear();
          state='hidden';
          return;
        }
        if(route!==currentRoute()) return load();
        const remaining = Math.min(600,owner.expiresIn)*1000-(Date.now()-started);
        if(remaining<=0) return expire();
        state='ready';
        project=owner.project;
        recent=owner.recent===true;
        win.clearTimeout(expiry);
        expiry=win.setTimeout(expire,remaining);
        if (selection) {
          detail=result;
          next=detail.sessions.next;
          if (selection.session) return review('revoke-session',selection.session);
          screen(banner+accounts.profile(detail,sessionPages.length));
        } else {
          records=result[route];
          next=records.next;
          const content=accounts.directory(route)?accounts.list(route,records,cursors.length)
            : route==='policy'||route==='email'?settings.render(route,records,recent)
            : route==='overview'?overview(result)
            : monitoring.render(route,records,cursors.length,filters);
          screen(banner+content);
        }
      };
    },error=>{
      if(error.status===401) return returning ? expire() : signedOut();
      if (selection && project && [400,404].includes(error.status)) {
        const message = error.status===400 ? 'Enter a complete email address or user ID.' :
          selection.term ? 'No account matches this email or user ID.' : 'This account is no longer available.';
        return load(false,null,banner+accounts.notice(message,true));
      }
      clear();
      state='unavailable';
      render(entrance('<div>'+banner+unavailable()+'</div>'));
    });
  }
  function review(key,session) {
    const user = detail.user;
    const markup = accounts.review(user,key,session);
    if (!recent) return verify(user.id);
    pendingChange = {user,key,session};
    state='review';
    screen(markup);
    root.querySelector('#confirmation, #confirm [data-action="cancel"]').focus();
  }
  function prepareSettings(form,test=false) {
    if (!recent) return verify(null);
    try {
      const edit=settings.prepare(records,form,project,test);
      pendingChange={edit};
      state='review';
      screen(settings.review(edit));
      root.querySelector('#confirm [data-action=cancel]').focus();
    } catch(error) {
      form.querySelector('[role=alert]').textContent=error.message;
    }
  }
  function verify(id) {
    // Never carry a pending mutation across a proof or cookie rotation.
    pendingChange = records = detail = undefined;
    state='verify';
    render(signIn('',true));
    verifyingId=id ? {id} : null;
    root.querySelector('#password').focus();
  }
  function commitChange(form) {
    const change = pendingChange;
    if (!change || (change.key==='delete' && form.elements.confirmation.value!==change.user.email)) return;
    pendingChange = undefined;
    state='saving';
    render(entrance(waiting('Applying change…')));
    return run(async get=>{
      const message=change.edit ? accounts.notice(await settings.save(get,change.edit))
        : await accounts.change(get,change);
      return ()=>{
        if (change.edit || currentRoute()!==route || change.key==='delete') return load(true,null,message);
        return load(false,{id:change.user.id},message);
      };
    },error=>{
      if (error.status===401) return expire();
      if (error.status===403 && error.code==='recent_auth_required') return verify(change.user?.id);
      if (change.edit) {
        const msg=error.status===409?'Settings changed or the test is unavailable. Review the latest revision and delivery status.'
          :error.status===429?'Rate limited. Try again in '+(error.retry||60)+' seconds.'
          :error.status===400 || error.status===403?'The server refused the settings request.'
          :'Result not confirmed. Check the saved revision and audit log before trying again.';
        return load(true,null,accounts.notice(msg,true));
      }
      if (error.status===409 || error.status===404) {
        const msg=error.status===409 ? 'The account changed. Review its current state before trying again.'
          : 'This account or session is no longer available.';
        return load(false,currentRoute()===route ? {id:change.user.id} : null,accounts.notice(msg,true));
      }
      const message = error.status===429 ? 'Rate limited. Wait '+(error.retry||60)+' seconds before reviewing the action.'
        : error.status===403 || error.status===400 ? 'The server refused this action.'
        : 'Change not confirmed. Check the account and audit log before trying again.';
      detail = records = undefined;
      state='uncertain';
      screen(accounts.notice(message,true)+'<div class="account-tools"><button data-action="back">Reload list</button><a href="#audit">Open audit log</a></div>');
    });
  }
  function login(form) {
    const verification=state==='verify';
    const selection=verifyingId;
    state='signing-in';
    const values = {password:form.elements.password.value,code:form.elements.code.value};
    form.reset();
    render(entrance(waiting(verification?'Verifying…':'Signing in…')));
    return run(async get=>{
      await get(verification?'reauthenticate':'login',values);
      return ()=>{
        state='authenticated';
        if (verification && currentRoute()===route) {
          return load(false,selection,accounts.notice('Identity verified. Choose and confirm the action again.'));
        }
        load();
      };
    },error=>{
      if(error.status===429) {
        const seconds = error.retry>0 ? error.retry : 60;
        const msg='Too many attempts. Try again in '+seconds+' seconds.';
        if (verification) {
          state='verify';
          render(signIn(msg,true));
        } else signedOut(msg);
        const submit=root.querySelector('[type="submit"]');
        submit.disabled=true;
        win.setTimeout(()=>{submit.disabled=false;},seconds*1000);
      } else if(verification) {
        signedOut('Verification failed. Sign in again with a fresh code.');
      } else if(error.status===401 || error.status===400) {
        signedOut('Check your password and enter a fresh authenticator code.');
      } else {
        signedOut('Sign-in could not be confirmed. Check your connection and try again.');
      }
    });
  }
  function logout() {
    clear();
    state='signing-out';
    render(entrance(waiting('Signing out…')));
    channel?.postMessage('clear');
    return run(async get=>{
      await get('logout',{});
      return ()=>signedOut();
    },error=>{
      if(error.status===401) return signedOut();
      state='logout-failed';
      render(entrance(unavailable(true)));
    });
  }
  root.addEventListener('submit',event=>{
    event.preventDefault();
    const form=event.target;
    if (state==='ready' && form.matches('#audit-filters')) {
      const query=monitoring.readFilters(form);
      if (!query) return;
      filters=query;
      load();
    } else if (state==='ready' && form.classList.contains('settings')) {
      prepareSettings(form);
    } else if (state==='ready' && form.id==='search') {
      load(false,{term:form.elements.term.value});
    } else if (state==='review' && form.id==='confirm') {
      commitChange(form);
    } else if ((state==='signed-out' || state==='verify') && !form.querySelector('[type="submit"]').disabled) {
      login(form);
    }
  });
  root.addEventListener('input',event=>{
    if (event.target.id==='confirmation' && pendingChange?.key==='delete') {
      root.querySelector('#confirm [type="submit"]').disabled=event.target.value!==pendingChange.user.email;
    }
  });
  root.addEventListener('click',event=>{
    const button = event.target.closest('button');
    if(event.target.closest('nav a[aria-current]')) {
      if (detail) return load();
      root.querySelector('[aria-expanded="true"]')?.click();
    }
    if(!button || button.disabled) return;
    const {theme,action,user,change,session} = button.dataset;
    if (state==='ready' && action==='verify-settings') return verify(null);
    if (state==='ready' && button.dataset.test) return prepareSettings(button.form,true);
    if (state==='ready' && accounts.directory(route)) {
      if (user!==undefined) {
        const row=records.items[user];
        return load(false,{id:route==='users'?row.id:row.userId});
      }
      if (change==='revoke-session') {
        const row=(detail?.sessions ?? records).items[session];
        if (!detail) return load(false,{id:row.userId, session:row});
        return review(change,row);
      }
      if (change && detail) return review(change);
    }
    if(theme) { appearance=theme; applyTheme(); return; }
    switch(action) {
      case 'menu': {
        const opened = root.querySelector('.layout').classList.toggle('open');
        button.setAttribute('aria-expanded',String(opened));
        break;
      }
      case 'show': {
        const password=doc.getElementById('password'), show=password.type==='password';
        password.type=show?'text':'password';
        button.setAttribute('aria-label',show?'Hide password':'Show password');
        button.innerHTML=icon(show?'hide':'eye');
        break;
      }
      case 'retry': load(); break;
      case 'back': load(false); break;
      case 'cancel': load(false,verifyingId||target()); break;
      case 'reset-filters': filters={}; load(); break;
      case 'refresh': load(!detail,target()); break;
      case 'logout': logout(); break;
      case 'prev': case 'next':
        if(action==='next' && next) pages().push(next);
        else if(action==='prev' && pages().length) pages().pop();
        else break;
        load(false,detail?{...target(),page:true}:null);
        break;
    }
  });
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape') root.querySelector('[aria-expanded="true"], [data-action="cancel"]')?.click();
  });
  function inspect(event) {
    const bar=event.target.closest('.bar');
    const period=root.querySelector('.activity .panel-head span');
    if(bar && period) period.textContent = ['focusin','pointerover'].includes(event.type) ?
      bar.getAttribute('aria-label') : 'Last 24 hours';
  }
  for(const name of ['focusin','focusout','pointerover','pointerout']) root.addEventListener(name,inspect);
  win.addEventListener('hashchange',()=>{
    if(project && currentRoute()!==route && state!=='saving' && state!=='signing-in') load();
  });
  if(channel) channel.onmessage=e=>{ if(e.data==='clear' && (project || state==='loading' || state==='hidden')) signedOut(); };
  // Never let a history restoration display an old DOM. Revalidate when
  // returning to an open dashboard, without periodically renewing idle tabs.
  win.addEventListener('pagehide',()=>{ clear(); state='hidden'; });
  win.addEventListener('pageshow',e=>{ if(e.persisted) load(); });
  doc.addEventListener('visibilitychange',()=>{
    if(doc.hidden && state!=='verify' && state!=='signing-in' && (project || state==='loading')) {
      clear();
      state='hidden';
    } else if(!doc.hidden && state==='hidden') {
      state='authenticated';
      load();
    }
  });
  return load();
}

if(typeof window!=='undefined') mount(window,window.fetch.bind(window));
