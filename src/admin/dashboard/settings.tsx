import {date, badge, icon} from './views';
import type {Read} from './accounts';
import type {ReactNode} from 'react';

type Policy = {mfa_mode:string;revision:number; registration_open:boolean;password_min_chars:number;login_limit:number;session_seconds:number};
type Kind = 'signup'|'reset';
type Email = {
  delivery:{workerOnline:boolean;lastAttempt?:string;recent:boolean;lastResult:string;testEnabled:boolean;
    testState:string;testAt?:string;testKind:Kind;testRevision:number;retryAfter:number};
  mail:{pending:number;retry:number;unreadable:number;oldestSeconds:number};
  templates:Record<Kind,{revision:number;path:string;subject:string;body:string}>;
  paths:Record<Kind,string[]>;
};
export type Settings = Policy|Email;
type Edit = {path:string;payload:{revision:number};title:string;summary:ReactNode};


const controls = [
  ['password_min_chars','Minimum password length',15,64,'characters','Enforced when setting or resetting a password. The maximum is 512 UTF-8 bytes.'],
  ['login_limit','Sign-in limit',4,12,'requests','Per email every ten minutes. Each password submission counts. MFA confirmation has a separate five-attempt limit.'],
  ['session_seconds','Session lifetime',300,7200,'seconds','Applies to new application sessions. Existing sessions keep their expiry.']
] as const;
const names={signup:'Email verification',reset:'Password reset'};
const verifyButton=<button data-action="verify-settings" type="button">Verify to edit</button>;
const footer=(recent:boolean)=><div className="save-row"><span role="alert"></span>{recent?
  <button type="submit" className="commit">Review changes</button>:verifyButton}</div>;

function policy(p:Policy,recent:boolean) {
  return <form className="panel settings" id="policy" method="post">
    <div className="panel-head"><h2>Authentication policy</h2><span>Revision {p.revision}</span></div>
    <fieldset disabled={!recent}>
    <label className="rule"><span>Application MFA<small>Optional still protects enrolled users. Tightening this setting ends affected password-only sessions immediately. Studio always requires MFA.</small></span>
      <select name="mfa_mode" defaultValue={p.mfa_mode ?? 'required'}>
        <option value="required">Required</option><option value="optional">Optional</option><option value="disabled">Disabled</option>
      </select></label>
    <label className="rule"><span>Allow registration<small>Closing registration cancels outstanding signup links. Existing users can still sign in and recover access.</small></span>
      <input type="checkbox" name="registration_open" role="switch" defaultChecked={p.registration_open}/></label>
    {controls.map(([key,title,min,max,unit,hint])=><label key={key} className="rule">
      <span>{title}<small>{hint}</small></span>
      <span className="numeric"><input name={key} type="number" min={min} max={max} required defaultValue={p[key]}/>
        <small>{min}–{max} {unit}</small></span></label>)}
    </fieldset>{footer(recent)}
  </form>;
}

function delivery({delivery:d,mail:m}:Email) {
  const relay=!d.workerOnline?'Worker offline':m.unreadable>0?'Missing mail key':
    !d.lastAttempt?'Untested':!d.recent?'No recent result':
    d.lastResult==='accepted'?'Relay accepted':d.lastResult==='permanent'?'Relay rejected':'Temporary failure';
  const status=badge(relay,relay==='Relay accepted'?'ok':'warn');
  const last=d.testAt?`${names[d.testKind]} · revision ${d.testRevision} · ${d.testState} · ${date(d.testAt)}`:'No test yet';
  return <section className="panel delivery">
    <div className="panel-head"><h2>Delivery readiness</h2><a href="#mail">Monitor delivery {icon('arrow')}</a></div>
    <dl className="facts">
      <div><dt>Last SMTP attempt</dt><dd>{date(d.lastAttempt)}</dd></div>
      <div><dt>Pending</dt><dd>{m.pending}</dd></div>
      <div><dt>Retrying</dt><dd>{m.retry}</dd></div>
      <div><dt>Oldest pending</dt><dd>{m.oldestSeconds} seconds</dd></div>
    </dl>
    <div className="probe">{status} <b>Last test</b> {last}<small>{!d.testEnabled?'The operator must configure a test address on the worker.':
      'Tests go only to the operator’s test inbox. Refresh to check results. Relay acceptance does not guarantee inbox delivery.'}</small></div>
  </section>;
}

function editor(data:Email,kind:Kind,recent:boolean) {
  const {delivery:d}=data;
  const current=data.templates[kind], paths=data.paths[kind];
  const path=current.path||paths[0];
  const ready=d.workerOnline && d.testEnabled && !['queued','sending'].includes(d.testState) && !d.retryAfter;
  return <form method="post" className="settings panel template" id={kind} autoComplete="off">
    <div className="panel-head"><h2>{names[kind]}</h2><span>Revision {current.revision}</span></div>
    <fieldset disabled={!recent}>
      <label>Application path
        <select name="destination" required defaultValue={paths.includes(path)?path:''}>
          {paths.includes(path)?'':<option value="">Choose an approved path</option>}
          {paths.map(p=><option key={p} value={p}>{p}</option>)}
        </select>
      </label>
      <label>Subject<input required maxLength={100} name="subject" defaultValue={current.subject}/></label>
      <label>Message<textarea name="body" required rows={6} maxLength={1200} defaultValue={current.body}/></label>
      <small>Use plain text with one {'{{link}}'} on its own line. No HTML, other links or extra placeholders.</small>
    </fieldset>
    {footer(recent)}
    <div className="probe"><small>{d.retryAfter?'Test cooldown active. Refresh after '+d.retryAfter+' seconds.':'Tests use the saved version.'}</small>
      <button type="button" data-test={kind} disabled={!ready||!recent}>{icon('mail')}Send test</button></div>
  </form>;
}

export function render(data:Settings,recent:boolean) {
  return 'registration_open' in data ? policy(data,recent) :
    <>{delivery(data)}<div className="editors">{editor(data,'signup',recent)}{editor(data,'reset',recent)}</div></>;
}

function diff(p:Policy,fields:HTMLFormControlsCollection):Edit {
  const payload:Partial<Policy> & {revision:number}={revision:p.revision};
  const changes=[];
  const mode=(fields.namedItem('mfa_mode') as HTMLSelectElement)?.value;
  if(mode && mode!==(p.mfa_mode ?? 'required')){
    payload.mfa_mode=mode;
    changes.push(mode==='disabled'?'Disable MFA for everyone, including enrolled users. Saved factors will remain available when MFA resumes.':'Set application MFA to '+mode+'. Affected password-only sessions will end immediately.');
  }
  const open=(fields.namedItem('registration_open') as HTMLInputElement).checked;
  if(open!==p.registration_open) {
    payload.registration_open=open;
    changes.push(open?'Open registration':'Close registration and invalidate all pending signup links. Reopening will not restore them.');
  }
  for(const [name,title,min,max,unit] of controls) {
    const n=Number((fields.namedItem(name) as HTMLInputElement).value);
    if(!Number.isInteger(n)|| n<min || n>max) throw Error(title+' must be between '+min+' and '+max+'.');
    if(n!==p[name]) {
      payload[name]=n;
      changes.push(`${title} · ${p[name]} → ${n} ${unit}`);
    }
  }
  if(!changes.length) throw Error('No policy changes to save.');
  return {path:'policy',payload,title:'Update authentication policy?',summary:changes.map(line=><p key={line}>{line}</p>)};
}

export function prepare(data:Settings,form:HTMLFormElement,origin:string,test=false):Edit {
  if('registration_open' in data) return diff(data,form.elements);
  const kind=form.id as Kind;
  const field=(key:string)=>(form.elements.namedItem(key) as HTMLInputElement).value;
  const current=data.templates[kind], paths=data.paths[kind];
  const path=field('destination'), subject=field('subject'), body=field('body');
  const payload={kind,revision:current.revision};
  const changed=subject!==current.subject || body!==current.body || path!==(current.path||paths[0]);
  if(!paths.includes(path)) throw Error('Choose an approved path.');
  if(test && changed) throw Error('Save or discard your edits before sending a test.');
  if(!test && !changed) throw Error('No template changes to save.');
  const prose=(s:string)=>/^[\p{L}\p{N} .,!?()’'-]*$/u.test(s) && !/\.+[^. ]/u.test(s);
  const size=(s:string)=>new TextEncoder().encode(s).length;
  if(!subject.trim() || size(subject)>100 || !prose(subject)) throw Error('Use a plain subject up to 100 bytes without links or placeholders.');
  if(size(body)>1200 || body.split('{{link}}').length!==2 ||
    !body.split('\n').every(line=>line==='{{link}}'||prose(line))) {
    throw Error('Use up to 1200 bytes of plain text and a single {{link}} line. Use basic punctuation only.');
  }
  const preview=body.replace('{{link}}',()=>origin+path+'#studio-test');
  const summary=<><p>{names[kind]} · {test?'Send a synthetic message to the operator’s test inbox.':'Only new jobs will use this version.'}</p>
    <div className="preview"><strong>{subject}</strong><pre>{preview}</pre></div>
    <small>The sample link cannot authenticate anyone.</small></>;
  if(!test) Object.assign(payload,{path,template:{subject,body}});
  return {path:test?'email/test':'email',payload,title:test?'Send test email?':'Publish this template?',summary};
}

export function review({title,summary,path}:Edit) {
  return <form className="panel review" id="confirm" method="post"><h2>{title}</h2>{summary}
    <div className="account-tools"><button type="button" data-action="cancel">Cancel</button>
    <button className="commit" type="submit">{path==='email/test'?'Send test':'Save changes'}</button></div></form>;
}

export async function save(get:Read,edit:Edit) {
  const result=await get(edit.path,edit.payload) as {queued?:boolean;revision?:number};
  if(edit.path==='email/test' && result.queued===true) return 'Test queued. Refresh to check the relay result.';
  if(result.revision===edit.payload.revision+1) return 'Saved revision '+result.revision+'.';
  throw Error('Unconfirmed change');
}
