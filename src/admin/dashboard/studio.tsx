import * as monitoring from './monitoring';
import * as settings from './settings';
import * as accounts from './accounts';
import {routes, paths} from './views';
import {Shell, entrance, signIn, waiting, unavailable, type Route} from './layout';
import {Overview, type Dashboard} from './overview';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {ReactNode} from 'react';
import {QueryClient} from '@tanstack/react-query';

import type {User, Session, Page, Profile, Selection, Read} from './accounts';
type Owner = {role:string;project:string;recent:boolean;expiresIn:number};
type ApiError = Error & {status?:number;retry?:number;code?:string};
type Change = {user:User;key:string;session:Session|undefined;edit?:never} |
  {edit:ReturnType<typeof settings.prepare>;user?:never;key?:never};

async function request(fetch:typeof globalThis.fetch, signal:AbortSignal, path:string, body?:object) {
  const response = await fetch('/api/admin/'+path, {
    signal, credentials:'same-origin', mode:'same-origin', redirect:'error',
    cache:'no-store', referrerPolicy:'same-origin',
    ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {})
  });
  if (!response.ok) {
    const error:ApiError = new Error('Studio request failed');
    error.status = response.status;
    error.retry = Number(response.headers.get('Retry-After'));
    if (response.status===403) error.code = (await response.json().catch(()=>null))?.code;
    throw error;
  }
  const result = await response.json();
  if (!result?.data) throw new Error('Invalid response');
  return result;
}

export function mount(win:Window & typeof globalThis, fetch:typeof globalThis.fetch) {
  const doc = win.document, root = doc.getElementById('studio')!;
  const view = createRoot(root);
  const queries = new QueryClient({defaultOptions:{queries:{
    retry:false, networkMode:'always', gcTime:0, staleTime:0,
    refetchOnWindowFocus:false, refetchOnReconnect:false, structuralSharing:false
  }}});
  const channel = win.BroadcastChannel && new win.BroadcastChannel('authrook.studio');
  const currentRoute = ():Route => {
    const key = win.location.hash.slice(1);
    return Object.hasOwn(routes,key) ? key as Route : 'overview';
  };
  let active:AbortController|undefined, deadline:number|undefined, expiry:number|undefined;
  let state:string, project:string|undefined, route:Route|undefined, appearance='System';
  let cursors:string[]=[], next:string|undefined, sessionPages:string[]=[], filters:Record<string,string>={};
  let detail:Profile|undefined, records:Page<User>|Page<Session>|settings.Settings|undefined, pendingChange:Change|undefined;
  let recent=false, verifyingId:Selection|null=null;
  const pages = () => detail ? sessionPages : cursors;
  const target = () => detail ? {id:detail.user.id} : null;
  const dark = win.matchMedia?.('(prefers-color-scheme: dark)');
  const applyTheme = () => {
    doc.documentElement.dataset.appearance = appearance==='System' ? (dark?.matches?'Dark':'Light') : appearance;
    for(const button of root.querySelectorAll<HTMLElement>('[data-theme]')) {
      button.setAttribute('aria-pressed',String(button.dataset.theme===appearance));
    }
  };
  dark?.addEventListener('change', applyTheme);
  function render(content:ReactNode) {
    // Clear sensitive screens synchronously, including pagehide and sign-out.
    flushSync(()=>view.render(content));
    applyTheme();
  }
  function cancel() {
    active?.abort();
    queries.clear();
    active = undefined;
    win.clearTimeout(deadline);
  }
  function clear() {
    cancel();
    win.clearTimeout(expiry);
    project = route = next = undefined;
    detail = records = pendingChange = undefined;
    recent=false;
    verifyingId=null;
    sessionPages = [];
    cursors = [];
    filters = {};
    render(null);
  }
  function signedOut(message?:string) {
    clear();
    state = 'signed-out';
    render(signIn(message));
  }
  function expire() {
    signedOut('Your session ended. Sign in again.');
  }
  // A superseded request may still finish, even after abort. Only its
  // initiating operation may commit the result to the current screen.
  async function run(work:(get:Read, signal:AbortSignal)=>Promise<()=>unknown>, failure:(error:ApiError)=>unknown) {
    cancel();
    const controller = active = new AbortController();
    deadline = win.setTimeout(()=>controller.abort(),12000);
    const get:Read = async (path,body) => (await request(fetch,controller.signal,path,body)).data;
    try {
      const commit = await work(get,controller.signal);
      if(active===controller) {
        if(controller.signal.aborted) throw new Error('Timeout');
        commit();
      }
    } catch(error) {
      if(active===controller) failure(error as ApiError);
    } finally {
      if(active===controller) cancel();
    }
  }
  function screen(content:ReactNode) {
    render(<Shell project={project!} route={route!}>{content}</Shell>);
    root.querySelector('main')!.focus({preventScroll:true});
    win.scrollTo(0,0);
  }
  function load(reset=true, selection:Selection|null=null, banner:ReactNode=null):Promise<void> {
    const returning = Boolean(project) || state==='authenticated';
    if (route!==currentRoute()) filters={};
    const pageRoute = route = currentRoute();
    if (reset) cursors=[];
    if (!selection?.page) sessionPages=[];
    const cursor = (selection ? sessionPages : cursors).at(-1);
    next = records = detail = pendingChange = undefined;
    verifyingId=null;
    state = 'loading';
    const pending = waiting('Loading '+routes[route].toLowerCase()+'…');
    root.querySelector<HTMLElement>('[data-action=menu][aria-expanded=true]')?.click();
    render(project ? <Shell project={project} route={route}>{banner}{pending}</Shell>
      : entrance(waiting('Checking session…')));
    return run(async (_,signal)=>{
      const started = Date.now();
      const params = new URLSearchParams(pageRoute==='audit'?filters:{});
      if(cursor) params.set(pageRoute==='audit'?'before':'after',cursor);
      const query = params.toString() ? '?'+params : '';
      // Only the active read exists in memory. Keep email, IDs and filters out of keys.
      const {owner,result} = await queries.fetchQuery({
        queryKey:['studio',pageRoute,selection?'profile':'page'],
        queryFn:async ({signal:querySignal})=>{
          let session:Owner|undefined;
          const read:Read = async (path,body)=>{
            const response = await request(fetch,AbortSignal.any([signal,querySignal]),path,body);
            session=response.session;
            return response.data;
          };
          const result=selection ? await accounts.lookup(read,selection,cursor)
            : await read(pageRoute==='overview'?'dashboard':pageRoute+query);
          if(session?.role!=='owner' || typeof session.project!=='string' || !Number.isFinite(session.expiresIn)) {
            throw new Error('Invalid session');
          }
          return {owner:session,result};
        }
      });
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
          detail=result as Profile;
          next=detail.sessions.next;
          if (selection.session) return review('revoke-session',selection.session);
          screen(<>{banner}{accounts.profile(detail,sessionPages.length)}</>);
        } else {
          if (pageRoute==='overview') {
            return screen(<>{banner}<Overview {...result as Dashboard}/></>);
          }
          next=(result as {next?:string}).next;
          let content:ReactNode;
          if(accounts.directory(pageRoute)) {
            records=result as Page<User>|Page<Session>;
            content=accounts.list(pageRoute,records,cursors.length);
          } else if (pageRoute==='policy'||pageRoute==='email') {
            records=result as settings.Settings;
            content=settings.render(records,recent);
          } else {
            content=monitoring.render(pageRoute,result,cursors.length,filters);
          }
          screen(<>{banner}{content}</>);
        }
      };
    },error=>{
      if(error.status===401) return returning ? expire() : signedOut();
      if (selection && project && [400,404].includes(error.status??0)) {
        const message = error.status===400 ? 'Enter a complete email address or user ID.' :
          selection.term ? 'No account matches this email or user ID.' : 'This account is no longer available.';
        return load(false,null,<>{banner}{accounts.notice(message,true)}</>);
      }
      clear();
      state='unavailable';
      render(entrance(<div>{banner}{unavailable()}</div>));
    });
  }
  function review(key:string,session?:Session) {
    const user = detail!.user;
    const markup = accounts.review(user,key,session);
    if (!recent) return verify(user.id);
    pendingChange = {user,key,session};
    state='review';
    screen(markup);
    root.querySelector<HTMLElement>('#confirmation, #confirm [data-action="cancel"]')!.focus();
  }
  function prepareSettings(form:HTMLFormElement,test=false) {
    if (!recent) return verify(null);
    try {
      const edit=settings.prepare(records as settings.Settings,form,project!,test);
      pendingChange={edit};
      state='review';
      screen(settings.review(edit));
      root.querySelector<HTMLButtonElement>('#confirm [data-action=cancel]')!.focus();
    } catch(error) {
      form.querySelector<HTMLElement>('[role=alert]')!.textContent=(error as Error).message;
    }
  }
  function verify(id?:string|null) {
    // Never carry a pending mutation across a proof or cookie rotation.
    pendingChange = records = detail = undefined;
    state='verify';
    render(signIn('',true));
    verifyingId=id ? {id} : null;
    root.querySelector<HTMLInputElement>('#password')!.focus();
  }
  function commitChange(form:HTMLFormElement) {
    const change = pendingChange;
    if (!change || (change.key==='delete' && (form.elements.namedItem('confirmation') as HTMLInputElement).value!==change.user.email)) return;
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
      screen(<>{accounts.notice(message,true)}<div className="account-tools"><button data-action="back">Reload list</button><a href="#audit">Open audit log</a></div></>);
    });
  }
  function login(form:HTMLFormElement) {
    const verification=state==='verify';
    const selection=verifyingId;
    state='signing-in';
    const values = {password:(form.elements.namedItem('password') as HTMLInputElement).value,code:(form.elements.namedItem('code') as HTMLInputElement).value};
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
        const seconds = error.retry && error.retry>0 ? error.retry : 60;
        const msg='Too many attempts. Try again in '+seconds+' seconds.';
        if (verification) {
          state='verify';
          render(signIn(msg,true));
        } else signedOut(msg);
        const submit=root.querySelector<HTMLButtonElement>('[type="submit"]')!;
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
    const form=event.target as HTMLFormElement;
    if (state==='ready' && form.matches('#audit-filters')) {
      const query=monitoring.readFilters(form);
      if (!query) return;
      filters=query;
      load();
    } else if (state==='ready' && form.classList.contains('settings')) {
      prepareSettings(form);
    } else if (state==='ready' && form.id==='search') {
      load(false,{term:(form.elements.namedItem('term') as HTMLInputElement).value});
    } else if (state==='review' && form.id==='confirm') {
      commitChange(form);
    } else if ((state==='signed-out' || state==='verify') && !form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled) {
      login(form);
    }
  });
  root.addEventListener('input',event=>{
    if ((event.target as HTMLInputElement).id==='confirmation' && pendingChange?.key==='delete') {
      root.querySelector<HTMLButtonElement>('#confirm [type="submit"]')!.disabled=(event.target as HTMLInputElement).value!==pendingChange.user.email;
    }
  });
  root.addEventListener('click',event=>{
    const button = (event.target as Element).closest('button');
    if((event.target as Element).closest('nav a[aria-current]')) {
      if (detail) return load();
      root.querySelector<HTMLElement>('[aria-expanded="true"]')?.click();
    }
    if(!button || button.disabled) return;
    const {theme,action,user,change,session} = button.dataset;
    if (state==='ready' && action==='verify-settings') return verify(null);
    if (state==='ready' && button.dataset.test) return prepareSettings(button.form!,true);
    if (state==='ready' && accounts.directory(route)) {
      if (user!==undefined) {
        const row=(records as Page<User|Session>).items[Number(user)];
        return load(false,{id:'userId' in row?row.userId:row.id});
      }
      if (change==='revoke-session') {
        const row=(detail?.sessions ?? records as Page<Session>).items[Number(session)];
        if (!detail) return load(false,{id:row.userId, session:row});
        return review(change,row);
      }
      if (change && detail) return review(change);
    }
    if(theme) { appearance=theme; applyTheme(); return; }
    switch(action) {
      case 'menu': {
        const opened = root.querySelector<HTMLElement>('.layout')!.classList.toggle('open');
        button.setAttribute('aria-expanded',String(opened));
        break;
      }
      case 'show': {
        const password=doc.getElementById('password') as HTMLInputElement, show=password.type==='password';
        password.type=show?'text':'password';
        button.setAttribute('aria-label',show?'Hide password':'Show password');
        button.querySelector('path')!.setAttribute('d',paths[show?'hide':'eye']);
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
    if(e.key==='Escape') root.querySelector<HTMLElement>('[aria-expanded="true"], [data-action="cancel"]')?.click();
  });
  function inspect(event:Event) {
    const bar=(event.target as Element).closest('.bar');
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
