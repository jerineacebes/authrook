import {escape, date, table, badge, icon, pager} from './views.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sessionValid = s => uuid.test(s.id) && uuid.test(s.userId);
const status = u => u.disabledAt ? badge('Disabled','warn') : badge('Active','ok');
const timestamp = value => value ? new Date(value).toLocaleString() : '—';

const actions = {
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

export const directory = route => route==='users' || route==='sessions';

// Resolve a search once. All subsequent reads and writes target the UUID,
// even if the email is released and registered by someone else.
export async function lookup(get, target, cursor) {
  const term = target.term?.trim();
  const id = target.id || (uuid.test(term) && term.toLowerCase());
  if (id && !uuid.test(id)) throw new Error('Invalid ID');
  if (!id && !term?.includes('@')) throw Object.assign(new Error(),{status:400});
  const user = id ? await get('users/'+id) : await get('users/search',{email:term});
  if (!uuid.test(user.id) || (id ? user.id!==id : user.email!==term.toLowerCase()) ||
      !Number.isSafeInteger(user.revision) || user.revision<0 || typeof user.email!=='string' ||
      !user.email || typeof user.mfa!=='boolean') throw new Error('Invalid account');
  const sessions = await get('sessions?userId='+user.id+(cursor?'&after='+encodeURIComponent(cursor):''));
  if (!sessions.items.every(s=>sessionValid(s) && s.userId===user.id)) throw new Error('Invalid session');
  return {user, sessions};
}

export function notice(text, warning=false) {
  return `<div class="notice ${warning?'warning':''}" role="${warning?'alert':'status'}">
    ${icon(warning?'audit':'check')}<span>${escape(text)}</span></div>`;
}
export function searchBar() {
  return `<form id="search" class="lookup" role="search" method="post" autocomplete="off">
    <div>${icon('search')}<input name="term" type="search" aria-label="Exact email or user ID"
      placeholder="Exact email or user ID" required maxlength="254" spellcheck="false" autocapitalize="none"></div>
    <button type="submit">Search</button></form>`;
}
const userButton = (text,index) =>
  `<button type="button" class="person" data-user="${index}">${escape(text)}</button>`;
function sessionsTable(items, scoped) {
  const columns = scoped ? [] : ['User ID'];
  return table([...columns,'Session ID','MFA','Started','Expires','Action'],items.map((s,i)=>[
    ...(scoped?[]:[userButton(s.userId,i)]),
    `<code>${escape(s.id)}</code>`,s.mfa?'Yes':'No',date(s.createdAt),date(s.expiresAt),
    `<button data-change="revoke-session" data-session="${i}" aria-label="Revoke session ${escape(s.id)}">Revoke</button>`
  ]),'No active sessions');
}
export function list(route, records, page) {
  const rows = route==='users' ? table(['Email','Status','Verification','MFA','Created','Account'],
    records.items.map((u,i)=>[userButton(u.email,i),status(u),u.verifiedAt?'Verified':'Unverified',
      u.mfa?'Enrolled':'Off',date(u.createdAt),`<button data-user="${i}">View ${icon('arrow')}</button>`]),'No users yet')
    : sessionsTable(records.items,false);
  return searchBar()+rows+pager(page,records.next);
}

function identity(u) {
  return `<div class="identity"><div class="avatar">${escape(u.email[0].toUpperCase())}</div>
    <div><h2>${escape(u.email)}</h2><code>${escape(u.id)}</code></div>${status(u)}</div>`;
}
export function profile({user:u,sessions},page) {
  const button = key => `<button data-change="${key}" ${key==='delete'?'class="danger"':''}>${actions[key].title}</button>`;
  return `<div class="account-nav"><button data-action="back">${icon('arrow')}Back to list</button>${searchBar()}</div>
    <section class="panel">
      ${identity(u)}
      <dl class="facts">
        <div><dt>Created</dt><dd>${timestamp(u.createdAt)}</dd></div>
        <div><dt>Email verification</dt><dd>${u.verifiedAt?timestamp(u.verifiedAt):'Unverified'}</dd></div>
        <div><dt>Authenticator</dt><dd>${u.mfa?'Enrolled':'Not enrolled'}</dd></div>
        <div><dt>${u.disabledAt?'Disabled on':'Account revision'}</dt><dd>${u.disabledAt?timestamp(u.disabledAt):u.revision}</dd></div>
      </dl>
      <div class="account-tools">
        ${u.disabledAt?'':button('request-reset')}${button(u.disabledAt?'reactivate':'disable')}
        ${button('revoke-credentials')}${button('delete')}
      </div>
    </section>
    <div class="session-title"><h2>Active sessions</h2>${button('revoke-sessions')}</div>
    ${sessionsTable(sessions.items,true)}${pager(page,sessions.next)}`;
}

export function review(user, key, session) {
  if (!Object.hasOwn(actions,key) ||
      (key==='revoke-session')!==Boolean(session) ||
      (session && (!sessionValid(session) || user.id!==session.userId))) throw new Error('Invalid target');
  const {title,impact} = actions[key];
  const destructive = key==='delete' || key==='revoke-credentials' || key==='disable';
  return `<form id="confirm" class="panel review" method="post" autocomplete="off">
    <h2>${title}?</h2>${identity(user)}
    ${session?`<div class="session-target">Session ID <code>${escape(session.id)}</code>
      <small>Started ${timestamp(session.createdAt)} · Expires ${timestamp(session.expiresAt)}</small></div>`:''}
    <p>${impact}</p>
    ${key==='delete'?`<label for="confirmation">Type <b>${escape(user.email)}</b> to confirm deletion</label>
      <input id="confirmation" name="confirmation" required autocomplete="off" autocapitalize="none" spellcheck="false">`:''}
    <div class="account-tools"><button type="button" data-action="cancel">Cancel</button>
      <button type="submit" class="commit ${destructive?'danger':''}" ${key==='delete'?'disabled':''}>${title}</button></div>
  </form>`;
}

export async function change(get, {user, key, session}) {
  const body = {revision:user.revision};
  if (key==='delete') body.confirm=user.id;
  if (key==='revoke-session') body.sessionId=session.id;
  const receipt = await get('users/'+user.id+'/'+key,body);
  if (receipt.changed===false && receipt.eventId===null) {
    return notice(key==='request-reset'?'A reset is already pending.':'No account change was needed.');
  }
  if (receipt.changed!==true || typeof receipt.eventId!=='string' || !/^[1-9]\d*$/.test(receipt.eventId)) {
    throw new Error('Invalid receipt');
  }
  return notice(actions[key].done+' Audit event #'+receipt.eventId);
}
