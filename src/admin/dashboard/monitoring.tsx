import {date, badge, icon, label, panel, info, pager, table} from './views';
import type {ReactNode} from 'react';
import type {Page} from './accounts';

type Filters = Record<string,string>;
type Audit = {id:string;action:string;at:string;actor:string;outcome:string;actorId?:string;operator?:string;subject?:string;
  before?:Record<string,unknown>;after?:Record<string,unknown>};
type Delivery = {lastAttempt?:string;recent:boolean;lastResult:string;testEnabled:boolean;testAt?:string;testState?:string};
type Signal = {alerts:string[];observedAt:string;delivery:Delivery};
type Queue = {pending:number;workerLastSeen?:string;resetRequests:number};
type Health = Signal & {mail:Queue;database:string;coreLastSeen?:string;passwordSlotsAvailable:number;clockDriftMs:number;
  poolWaitMs:number;cleanupLagSeconds:number;backupAt?:string;backupAgeSeconds:number};
type Jobs = {queued:number;leased:number;retry:number;permanent:number;expired:number;invalid:number;exhausted:number;
  accepted:number;oldestSeconds:number;due:number;nextRetry?:string;maxAttempts:number;cancelled:number};
type Mail = Signal & Queue & Jobs & {byKind:Record<string,Jobs>;unreadable:number;failed:number;oldestResetSeconds:number};


const number = (n?:number) => n==null?'Unknown':Number(n).toLocaleString();
const age = (seconds?:number) => seconds==null?'Unknown':seconds<60?number(seconds)+'s':
  seconds<3600?Math.floor(seconds/60)+'m '+seconds%60+'s':
  seconds<86400?Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m':
  Math.floor(seconds/86400)+'d '+Math.floor(seconds%86400/3600)+'h';
const utc = (at?:string) => at ? new Date(at).toISOString().replace('T',' ').replace('Z',' UTC') : 'No report';
const facts = (rows:[string,ReactNode][]) => <dl className="facts">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;

export function readFilters(form:HTMLFormElement) {
  const result:Filters={};
  for(const name of ['hours','actor','outcome','action','subject','id']) {
    const value=(form.elements.namedItem(name) as HTMLInputElement).value.trim().toLowerCase();
    if(value) result[name]=value;
  }
  const invalid=(name:string,message:string)=>{
    form.querySelector('[role=alert]')!.textContent=message;
    (form.elements.namedItem(name) as HTMLElement).focus();
  };
  if(result.action && !/^[a-z_-]{1,64}$/.test(result.action))
    return invalid('action','Enter an exact action such as login_failed or disable-user.');
  if(result.subject && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result.subject))
    return invalid('subject','Enter the full subject UUID.');
  if(result.id && (!/^[1-9]\d{0,18}$/.test(result.id) || BigInt(result.id)>9223372036854775807n))
    return invalid('id','Enter a positive event ID of up to 9223372036854775807.');
  return result;
}

function filters(q:Filters,items:Audit[]) {
  const select=(name:string,title:string,choices:string[][])=><label>{title}<select name={name} defaultValue={q[name]??''}>{
    choices.map(([value,text])=><option key={value} value={value}>{text}</option>)
  }</select></label>;
  const input=(name:string,title:string,hint:string)=><label>{title}<input name={name} defaultValue={q[name]??''}
    list={name==='action'?'actions':undefined} maxLength={name==='action'?64:undefined}
    inputMode={name==='id'?'numeric':undefined} placeholder={hint}/></label>;
  const actions=new Set(['login','login_failed','factor_failed','admin_denied','policy_updated',...items.map(e=>e.action)]);
  return <form id="audit-filters" className="panel" autoComplete="off">
    {select('hours','Time range',[['','All history'],['1','Last hour'],['24','Last 24 hours'],['168','Last 7 days'],['720','Last 30 days']])}
    {select('actor','Actor',[['','All actors'],['core','Core'],['studio','Studio'],['operator','Operator']])}
    {select('outcome','Outcome',[['','All outcomes'],['success','Success'],['denied','Denied']])}
    {input('action','Action','All actions')}
    <datalist id="actions">{[...actions].map(a=><option key={a} value={a}></option>)}</datalist>
    {input('subject','Subject ID','Full UUID')}
    {input('id','Event ID','Exact ID')}
    <div className="filter-actions"><button type="button" data-action="reset-filters">Clear</button>
      <button className="primary" type="submit">{icon('search')}Apply filters</button></div>
    <div role="alert"></div></form>;
}

function changes({before,after}:Audit) {
  if(!before || !after) return '';
  const fields={mfa_mode:'Application MFA',revision:'Revision',registration_open:'Registration',password_min_chars:'Minimum characters',
    session_seconds:'Session seconds',login_limit:'Login limit'};
  const rows=Object.entries(fields).filter(([key])=>before[key]!==after[key]).map(([key,title])=>
    [title,String(before[key]),String(after[key])]);
  return rows.length?table(['Policy change','Before','After'],rows,''):'';
}

function audit(data:Page<Audit>,page:number,q:Filters) {
  const events=data.items.map(e=><details key={e.id} className="event">
    <summary><span>{label(e.action)}<small>#{String(e.id)}</small></span><span>{label(e.actor)}</span>
      {badge(e.outcome==='denied'?'Denied':'Success',e.outcome==='denied'?'warn':'ok')}
      <time>{date(e.at)}</time>{icon('arrow')}</summary>
    <div className="inspection">{facts([['Action',String(e.action)],['Time',utc(e.at)],
      ['Actor identity',String(e.operator??e.actorId??'Core')],['Subject ID',String(e.subject??'Unavailable')]])}
      {changes(e)}
      {e.outcome==='denied'?<p>Check nearby events for repeated denials, rate limits or policy changes. Anonymous attempts may have no subject ID.</p>:''}
    </div></details>);
  return <>{filters(q,data.items)}<section className="panel event-list"><div className="panel-head"><h2>Events</h2>
    <span>Newest first · Local time</span></div>{events.length?events:<div className="empty">No events match these filters.</div>}</section>{pager(page,data.next)}</>;
}

const guidance:Record<string,string[]>={
  core_stale:['Core heartbeat missing','Check the Core process and its private readiness endpoint. Verify database connectivity, grants and key configuration.'],
  worker_stale:['Worker heartbeat missing','Start the mail worker. Check its database grants and configuration, then refresh after the next heartbeat.'],
  mail_backlog:['Email backlog','Check worker liveness, unreadable jobs and relay results. Watch the oldest pending age fall after recovery.'],
  reset_backlog:['Reset requests waiting','Check the Core reset dispatcher and its database access before investigating SMTP.'],
  mail_unreadable:['Missing mail key','Restore the keys needed for pending jobs on every worker. Keep previous keys until the queue drains.'],
  relay_failed:['Relay failure','Check SMTP connectivity, TLS, authentication and sender permissions. Run a controlled test from Email and refresh the result.'],
  cleanup_late:['Cleanup delayed','Check Core cleanup, database contention and the volume of expired records.'],
  clock_drift:['Clock drift','Check time synchronization on Core and PostgreSQL hosts. Drift can disrupt authenticator codes.'],
  password_saturated:['Password capacity exhausted','Check sign-in traffic and memory pressure. Review rate limits and capacity before scaling Core.'],
  pool_slow:['Slow database acquisition','Check PostgreSQL connections, long transactions and pool saturation.'],
  backup_unknown:['Backup unknown','Verify that a backup completed successfully before recording its completion with auth.backup_completed.'],
  backup_stale:['Backup overdue','Inspect the scheduled backup and restore checks. Record the last successful completion time.']
};

function alerts(alerts:string[],observedAt:string) {
  return <section className="panel diagnostics"><div className="panel-head"><h2>{alerts.length?'Needs attention':'No active alerts'}</h2>
    <span>Snapshot · {date(observedAt)}</span></div>{alerts.map(code=>{
      const [title,help]=Object.hasOwn(guidance,code)?guidance[code]:['Service alert','Check the operator health report.'];
      return <details key={code}><summary>{badge(title,'warn')}<span>How to resolve {icon('arrow')}</span></summary><p>{help}</p></details>;
    })}</section>;
}

function relay(d:Delivery) {
  if(!d?.lastAttempt) return badge('Untested');
  if(!d.recent) return badge('No recent result');
  return d.lastResult==='accepted'?badge('Relay accepted','ok'):
    badge(d.lastResult==='permanent'?'Relay rejected':'Temporary failure','warn');
}

function health(h:Health) {
  const m=h.mail;
  const online=(key:string)=>h.alerts.includes(key)?badge('Stale','warn'):badge('Online','ok');
  const ms=(value:number)=>value==null?'Unknown':number(value)+' ms';
  return <>{alerts(h.alerts,h.observedAt)}<div className="split">
    {panel('Core API',<>{info('Heartbeat',online('core_stale'))}{info('Last seen',date(h.coreLastSeen))}{info('Password slots available',number(h.passwordSlotsAvailable))}{info('Clock drift',ms(h.clockDriftMs))}</>)}
    {panel('PostgreSQL',<>{info('Connection',h.database==='reachable'?badge('Connected','ok'):badge('Unknown','warn'))}{info('Core pool wait',ms(h.poolWaitMs))}{info('Cleanup lag',age(h.cleanupLagSeconds))}{info('Pending reset requests',number(m.resetRequests))}</>)}
    {panel('Email delivery',<>{info('Worker',online('worker_stale'))}{info('Last seen',date(m.workerLastSeen))}{info('Latest SMTP result',relay(h.delivery))}{info('Pending jobs',number(m.pending))}</>,'mail')}
    {panel('Backups',<>{info('Last completion',date(h.backupAt))}{info('Report age',age(h.backupAgeSeconds))}{info('Report status',!h.backupAt?badge('Unknown','warn'):h.alerts.includes('backup_stale')?badge('Overdue','warn'):badge('Current','ok'))}</>)}
    </div><small>Latest sample per service. Check each replica independently. A backup report records completion only. Verify restores separately.</small></>;
}

const kinds:Record<string,string>={signup:'Email verification',reset:'Password reset',security:'Security notices'};
function breakdown(kind:string,j:Jobs) {
  const pending=j.queued+j.leased+j.retry;
  const failed=j.permanent+j.expired+j.invalid+j.exhausted;
  return <details key={kind} className="kind"><summary><b>{kinds[kind]}</b><span>{number(pending)} pending</span>
    <span>{number(j.accepted)} accepted</span>{badge(number(failed)+' failed',failed?'warn':'')}{icon('arrow')}</summary>
    {facts([['Queued',number(j.queued)],['Leased',number(j.leased)],['Retrying',number(j.retry)],['Oldest pending',pending?age(j.oldestSeconds):'—'],
      ['Retries due now',number(j.due)],['Next scheduled retry',j.nextRetry?utc(j.nextRetry):'—'],['Most attempts pending',number(j.maxAttempts??0)],
      ['Cancelled',number(j.cancelled)],['Permanent rejection',number(j.permanent)],['Expired',number(j.expired)],
      ['Attempts exhausted',number(j.exhausted)],['Invalid payload',number(j.invalid)]])}
    {j.retry?<p>Retries run automatically with backoff. A worker can reclaim a job after its lease expires. Check worker health if due counts persist.</p>:''}
    {j.permanent?<p>Review the relay’s sender and recipient restrictions. Permanent rejections stop retries.</p>:''}
    {j.invalid?<p>Check the mail key configuration, application origin and worker version before requesting a fresh message.</p>:''}
    {j.expired||j.exhausted?<p>Expired and exhausted jobs are terminal. Restore service before requesting a new link.</p>:''}
    </details>;
}
function mail(m:Mail) {
  const d=m.delivery;
  const metrics:[string,number|string][]=[['Queued',m.queued],['Leased',m.leased],['Retrying',m.retry],['Oldest pending',m.pending?age(m.oldestSeconds):'—']];
  const rows=Object.keys(kinds).filter(k=>m.byKind[k]).map(k=>breakdown(k,m.byKind[k]));
  return <><div className="metrics">{metrics.map(([label,v])=><div key={label} className="metric"><span>{label}</span><strong>{typeof v==='string'?v:number(v)}</strong></div>)}</div>
    {alerts(m.alerts,m.observedAt)}
    <section className="panel diagnostics"><div className="panel-head"><h2>Outbox by message type</h2>
      <span>{number(m.accepted)} relay accepted · {number(m.failed)} failed</span></div>
      {rows.length?rows:<div className="empty">No retained jobs</div>}
      <p>Workers remove completed jobs seven days after creation. Relay acceptance does not guarantee inbox delivery.</p>
    </section>
    <div className="split">{panel('Mail worker',<>{info('Heartbeat',m.alerts.includes('worker_stale')?badge('Stale','warn'):badge('Online','ok'))}{info('Last seen',date(m.workerLastSeen))}{info('Unreadable jobs',number(m.unreadable))}{info('Reset requests awaiting Core',number(m.resetRequests))}{info('Oldest reset request',m.resetRequests?age(m.oldestResetSeconds):'—')}</>,'health')}
    {panel('SMTP relay',<>{info('Last attempt',date(d.lastAttempt))}{info('Latest result',relay(d))}{info('Test inbox',d.testEnabled?'Configured':'Disabled')}{info('Last test requested',date(d.testAt))}{info('Test status',d.testState?label(d.testState):'No test yet')}</>,'email')}</div>
    <div className="account-tools"><a href="#email">Open email settings to run a test {icon('arrow')}</a></div></>;
}

export function render(route:string,data:unknown,page:number,query:Filters) {
  if(route==='audit') return audit(data as Page<Audit>,page,query);
  if(route==='mail') return mail(data as Mail);
  return health(data as Health);
}
