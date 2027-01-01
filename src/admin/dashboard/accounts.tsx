import {date, table, badge, icon, pager} from './views';
export type User = {id:string;email:string;revision:number;mfa:boolean;disabledAt?:string;verifiedAt?:string;createdAt:string};
export type Session = {id:string;userId:string;createdAt:string;expiresAt:string;mfa:boolean};
export type Page<T> = {items:T[];next?:string};
export type Profile = {user:User;sessions:Page<Session>};
export type Selection = {term?:string;id?:string;session?:Session;page?:boolean};
export type Read = (path:string, body?:object)=>Promise<unknown>;
export type Action = {user:User;key:string;session?:Session};


const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sessionValid = (s:Session) => uuid.test(s.id) && uuid.test(s.userId);
const status = (u:User) => u.disabledAt ? badge('Disabled','warn') : badge('Active','ok');
const timestamp = (value:string) => value ? new Date(value).toLocaleString() : '—';

const actions:Record<string,{title:string;done:string;impact:string}> = {
  'request-reset': {
    title:'Send password reset', done:'Password reset queued. Delivery is pending.',
    impact:'Core will email a reset link to this address. A new link replaces any earlier reset link. Confirmed MFA stays in place.'
  },
  'revoke-session': {
    title:'Revoke session', done:'Session revoked.',
    impact:'Sign out only the session shown below. Other devices stay signed in.'
  },
  'revoke-sessions': {
    title:'Revoke all sessions', done:'All sessions revoked.',
    impact:'Sign out every device and cancel pending reset requests, email links and MFA setup. The user can sign in again if the account is active.'
  },
  'revoke-credentials': {
    title:'Revoke credentials', done:'Credentials revoked.',
    impact:'Remove the password and recovery codes, sign out every device and cancel pending links, resets and setup. The user will need a new password reset and their existing authenticator if enrolled. Losing that authenticator can lock them out.'
  },
  disable: {
    title:'Disable account', done:'Account disabled.',
    impact:'Block sign-in and password resets, sign out every device and cancel pending links and setup. The email address stays reserved.'
  },
  reactivate: {
    title:'Reactivate account', done:'Account reactivated.',
    impact:'Allow new sign-ins and password resets. Revoked sessions, links and credentials stay revoked.'
  },
  delete: {
    title:'Delete account', done:'Account permanently deleted.',
    impact:'Permanently remove this authentication account, credentials, factors and sessions. The email address becomes available for registration. This cannot be undone.'
  }
};

export const directory = (route?:string) => route==='users' || route==='sessions';

// Resolve a search once. All subsequent reads and writes target the UUID,
// even if the email is released and registered by someone else.
export async function lookup(get:Read, target:Selection, cursor?:string) {
  const term = target.term?.trim()??'';
  const id = target.id || (uuid.test(term) && term.toLowerCase());
  if (id && !uuid.test(id)) throw new Error('Invalid ID');
  if (!id && !term?.includes('@')) throw Object.assign(new Error(),{status:400});
  const {user,sessions} = (id ? await get('profiles/'+id+(cursor?'?after='+encodeURIComponent(cursor):'')) : await get('profiles/search',{email:term})) as Profile;
  if (!uuid.test(user.id) || (id ? user.id!==id : user.email!==term.toLowerCase()) ||
      !Number.isSafeInteger(user.revision) || user.revision<0 || typeof user.email!=='string' ||
      !user.email || typeof user.mfa!=='boolean') throw new Error('Invalid account');
  if (!sessions.items.every(s=>sessionValid(s) && s.userId===user.id)) throw new Error('Invalid session');
  return {user, sessions};
}

export function notice(text:string, warning=false) {
  return <div className={'notice '+(warning?'warning':'')} role={warning?'alert':'status'}>
    {icon(warning?'audit':'check')}<span>{text}</span></div>;
}
export function searchBar() {
  return <form id="search" className="lookup" role="search" method="post" autoComplete="off">
    <div>{icon('search')}<input name="term" type="search" aria-label="Exact email or user ID"
      placeholder="Exact email or user ID" required maxLength={254} spellCheck={false} autoCapitalize="none"/></div>
    <button type="submit">Search</button></form>;
}
const userButton = (text:string,index:number) =>
  <button type="button" className="person" data-user={index}>{text}</button>;
function sessionsTable(items:Session[], scoped:boolean) {
  const columns = scoped ? [] : ['User ID'];
  return table([...columns,'Session ID','MFA','Started','Expires','Action'],items.map((s,i)=>[
    ...(scoped?[]:[userButton(s.userId,i)]),
    <code>{s.id}</code>,s.mfa?'Yes':'No',date(s.createdAt),date(s.expiresAt),
    <button data-change="revoke-session" data-session={i} aria-label={'Revoke session '+s.id}>Revoke</button>
  ]),'No active sessions');
}
export function list(route:string, records:Page<User>|Page<Session>, page:number) {
  const rows = route==='users' ? table(['Email','Status','Verification','MFA','Created','Account'],
    (records as Page<User>).items.map((u,i)=>[userButton(u.email,i),status(u),u.verifiedAt?'Verified':'Unverified',
      u.mfa?'Enrolled':'Off',date(u.createdAt),<button data-user={i}>View {icon('arrow')}</button>]),'No users yet')
    : sessionsTable((records as Page<Session>).items,false);
  return <>{searchBar()}{rows}{pager(page,records.next)}</>;
}

function identity(u:User) {
  return <div className="identity"><div className="avatar">{u.email[0].toUpperCase()}</div>
    <div><h2>{u.email}</h2><code>{u.id}</code></div>{status(u)}</div>;
}
export function profile({user:u,sessions}:Profile,page:number) {
  const button = (key:string) => <button data-change={key} className={key==='delete'?'danger':''}>{actions[key].title}</button>;
  return <><div className="account-nav"><button data-action="back">{icon('arrow')}Back to list</button>{searchBar()}</div>
    <section className="panel">
      {identity(u)}
      <dl className="facts">
        <div><dt>Created</dt><dd>{timestamp(u.createdAt)}</dd></div>
        <div><dt>Email verification</dt><dd>{u.verifiedAt?timestamp(u.verifiedAt):'Unverified'}</dd></div>
        <div><dt>Authenticator</dt><dd>{u.mfa?'Enrolled':'Not enrolled'}</dd></div>
        <div><dt>{u.disabledAt?'Disabled on':'Account revision'}</dt><dd>{u.disabledAt?timestamp(u.disabledAt):u.revision}</dd></div>
      </dl>
      <div className="account-tools">
        {u.disabledAt?'':button('request-reset')}{button(u.disabledAt?'reactivate':'disable')}
        {button('revoke-credentials')}{button('delete')}
      </div>
    </section>
    <div className="session-title"><h2>Active sessions</h2>{button('revoke-sessions')}</div>
    {sessionsTable(sessions.items,true)}{pager(page,sessions.next)}</>;
}

export function review(user:User, key:string, session?:Session) {
  if (!Object.hasOwn(actions,key) ||
      (key==='revoke-session')!==Boolean(session) ||
      (session && (!sessionValid(session) || user.id!==session.userId))) throw new Error('Invalid target');
  const {title,impact} = actions[key];
  const destructive = key==='delete' || key==='revoke-credentials' || key==='disable';
  return <form id="confirm" className="panel review" method="post" autoComplete="off">
    <h2>{title}?</h2>{identity(user)}
    {session?<div className="session-target">Session ID <code>{session.id}</code>
      <small>Started {timestamp(session.createdAt)} · Expires {timestamp(session.expiresAt)}</small></div>:''}
    <p>{impact}</p>
    {key==='delete'?<><label htmlFor="confirmation">Type <b>{user.email}</b> to confirm deletion</label>
      <input id="confirmation" name="confirmation" required autoComplete="off" autoCapitalize="none" spellCheck={false}/></>:''}
    <div className="account-tools"><button type="button" data-action="cancel">Cancel</button>
      <button type="submit" className={'commit '+(destructive?'danger':'')} disabled={key==='delete'}>{title}</button></div>
  </form>;
}

export async function change(get:Read, {user,key,session}:Action) {
  const body:Record<string,number|string> = {revision:user.revision};
  if (key==='delete') body.confirm=user.id;
  if (key==='revoke-session') body.sessionId=session!.id;
  const receipt = await get('users/'+user.id+'/'+key,body) as {changed:boolean;eventId:string|null};
  if (receipt.changed===false && receipt.eventId===null) {
    return notice(key==='request-reset'?'A reset is already pending.':'No account change was needed.');
  }
  if (receipt.changed!==true || typeof receipt.eventId!=='string' || !/^[1-9]\d*$/.test(receipt.eventId)) {
    throw new Error('Invalid receipt');
  }
  return notice(actions[key].done+' Audit event #'+receipt.eventId);
}
