import {escape, date, badge, icon, label, panel, info, pager, table} from './views.mjs';

const number = n => n==null?'Unknown':Number(n).toLocaleString();
const age = seconds => seconds==null?'Unknown':seconds<60?number(seconds)+'s':
  seconds<3600?Math.floor(seconds/60)+'m '+seconds%60+'s':
  seconds<86400?Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m':
  Math.floor(seconds/86400)+'d '+Math.floor(seconds%86400/3600)+'h';
const utc = at => at ? new Date(at).toISOString().replace('T',' ').replace('Z',' UTC') : 'No report';
const facts = rows => `<dl class="facts">${rows.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

export function readFilters(form) {
  const result={};
  for(const name of ['hours','actor','outcome','action','subject','id']) {
    const value=form.elements.namedItem(name).value.trim().toLowerCase();
    if(value) result[name]=value;
  }
  const invalid=(name,message)=>{
    form.querySelector('[role=alert]').textContent=message;
    form.elements.namedItem(name).focus();
  };
  if(result.action && !/^[a-z_-]{1,64}$/.test(result.action))
    return invalid('action','Enter an exact action such as login_failed or disable-user.');
  if(result.subject && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result.subject))
    return invalid('subject','Enter the full subject UUID.');
  if(result.id && (!/^[1-9]\d{0,18}$/.test(result.id) || BigInt(result.id)>9223372036854775807n))
    return invalid('id','Enter a positive event ID of up to 9223372036854775807.');
  return result;
}

function filters(q,items) {
  const select=(name,title,choices)=>`<label>${title}<select name="${name}">${
    choices.map(([value,text])=>`<option value="${value}" ${q[name]===value?'selected':''}>${text}</option>`).join('')
  }</select></label>`;
  const input=(name,title,hint,attrs='')=>`<label>${title}<input name="${name}" value="${escape(q[name]??'')}" placeholder="${hint}" ${attrs}></label>`;
  const actions=new Set(['login','login_failed','factor_failed','admin_denied','policy_updated',...items.map(e=>e.action)]);
  return `<form id="audit-filters" class="panel" autocomplete="off">
    ${select('hours','Time range',[['','All history'],['1','Last hour'],['24','Last 24 hours'],['168','Last 7 days'],['720','Last 30 days']])}
    ${select('actor','Actor',[['','All actors'],['core','Core'],['studio','Studio'],['operator','Operator']])}
    ${select('outcome','Outcome',[['','All outcomes'],['success','Success'],['denied','Denied']])}
    ${input('action','Action','All actions','list="actions" maxlength="64"')}
    <datalist id="actions">${[...actions].map(a=>`<option value="${escape(a)}"></option>`).join('')}</datalist>
    ${input('subject','Subject ID','Full UUID')}
    ${input('id','Event ID','Exact ID','inputmode="numeric"')}
    <div class="filter-actions"><button type="button" data-action="reset-filters">Clear</button>
      <button class="primary" type="submit">${icon('search')}Apply filters</button></div>
    <div role="alert"></div></form>`;
}

function changes({before,after}) {
  if(!before || !after) return '';
  const fields={revision:'Revision',registration_open:'Registration',password_min_chars:'Minimum characters',
    session_seconds:'Session seconds',login_limit:'Login limit'};
  const rows=Object.entries(fields).filter(([key])=>before[key]!==after[key]).map(([key,title])=>
    [title,escape(before[key]),escape(after[key])]);
  return rows.length?table(['Policy change','Before','After'],rows,''):'';
}

function audit(data,page,q) {
  const events=data.items.map(e=>`<details class="event">
    <summary><span>${label(e.action)}<small>#${escape(e.id)}</small></span><span>${label(e.actor)}</span>
      ${badge(e.outcome==='denied'?'Denied':'Success',e.outcome==='denied'?'warn':'ok')}
      <time>${date(e.at)}</time>${icon('arrow')}</summary>
    <div class="inspection">${facts([['Action',escape(e.action)],['Time',utc(e.at)],
      ['Actor identity',escape(e.operator??e.actorId??'Core')],['Subject ID',escape(e.subject??'Unavailable')]])}
      ${changes(e)}
      ${e.outcome==='denied'?'<p>Check nearby events for repeated denials, rate limits or policy changes. Anonymous attempts may have no subject ID.</p>':''}
    </div></details>`).join('');
  return filters(q,data.items)+`<section class="panel event-list"><div class="panel-head"><h2>Events</h2>
    <span>Newest first · Local time</span></div>${events||'<div class="empty">No events match these filters.</div>'}</section>`+pager(page,data.next);
}

const guidance={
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

function alerts(alerts,observedAt) {
  return `<section class="panel diagnostics"><div class="panel-head"><h2>${alerts.length?'Needs attention':'No active alerts'}</h2>
    <span>Snapshot · ${date(observedAt)}</span></div>${alerts.map(code=>{
      const [title,help]=Object.hasOwn(guidance,code)?guidance[code]:['Service alert','Check the operator health report.'];
      return `<details><summary>${badge(title,'warn')}<span>How to resolve ${icon('arrow')}</span></summary><p>${help}</p></details>`;
    }).join('')}</section>`;
}

function relay(d) {
  if(!d?.lastAttempt) return badge('Untested');
  if(!d.recent) return badge('No recent result');
  return d.lastResult==='accepted'?badge('Relay accepted','ok'):
    badge(d.lastResult==='permanent'?'Relay rejected':'Temporary failure','warn');
}

function health(h) {
  const m=h.mail;
  const online=key=>h.alerts.includes(key)?badge('Stale','warn'):badge('Online','ok');
  const ms=value=>value==null?'Unknown':number(value)+' ms';
  return alerts(h.alerts,h.observedAt)+`<div class="split">
    ${panel('Core API',info('Heartbeat',online('core_stale'))+info('Last seen',date(h.coreLastSeen))+
      info('Password slots available',number(h.passwordSlotsAvailable))+info('Clock drift',ms(h.clockDriftMs)))}
    ${panel('PostgreSQL',info('Connection',h.database==='reachable'?badge('Connected','ok'):badge('Unknown','warn'))+
      info('Core pool wait',ms(h.poolWaitMs))+info('Cleanup lag',age(h.cleanupLagSeconds))+
      info('Pending reset requests',number(m.resetRequests)))}
    ${panel('Email delivery',info('Worker',online('worker_stale'))+info('Last seen',date(m.workerLastSeen))+
      info('Latest SMTP result',relay(h.delivery))+info('Pending jobs',number(m.pending)),'mail')}
    ${panel('Backups',info('Last completion',date(h.backupAt))+info('Report age',age(h.backupAgeSeconds))+
      info('Report status',!h.backupAt?badge('Unknown','warn'):h.alerts.includes('backup_stale')?badge('Overdue','warn'):badge('Current','ok')))}
    </div><small>Latest sample per service. Check each replica independently. A backup report records completion only. Verify restores separately.</small>`;
}

const kinds={signup:'Email verification',reset:'Password reset',security:'Security notices'};
function breakdown(kind,j) {
  const pending=j.queued+j.leased+j.retry;
  const failed=j.permanent+j.expired+j.invalid+j.exhausted;
  return `<details class="kind"><summary><b>${kinds[kind]}</b><span>${number(pending)} pending</span>
    <span>${number(j.accepted)} accepted</span>${badge(number(failed)+' failed',failed?'warn':'')}${icon('arrow')}</summary>
    ${facts([['Queued',number(j.queued)],['Leased',number(j.leased)],['Retrying',number(j.retry)],['Oldest pending',pending?age(j.oldestSeconds):'—'],
      ['Retries due now',number(j.due)],['Next scheduled retry',j.nextRetry?utc(j.nextRetry):'—'],['Most attempts pending',number(j.maxAttempts??0)],
      ['Cancelled',number(j.cancelled)],['Permanent rejection',number(j.permanent)],['Expired',number(j.expired)],
      ['Attempts exhausted',number(j.exhausted)],['Invalid payload',number(j.invalid)]])}
    ${j.retry?'<p>Retries run automatically with backoff. A worker can reclaim a job after its lease expires. Check worker health if due counts persist.</p>':''}
    ${j.permanent?'<p>Review the relay’s sender and recipient restrictions. Permanent rejections stop retries.</p>':''}
    ${j.invalid?'<p>Check the mail key configuration, application origin and worker version before requesting a fresh message.</p>':''}
    ${j.expired||j.exhausted?'<p>Expired and exhausted jobs are terminal. Restore service before requesting a new link.</p>':''}
    </details>`;
}
function mail(m) {
  const d=m.delivery;
  const metrics=[['Queued',m.queued],['Leased',m.leased],['Retrying',m.retry],['Oldest pending',m.pending?age(m.oldestSeconds):'—']];
  const rows=Object.keys(kinds).filter(k=>m.byKind[k]).map(k=>breakdown(k,m.byKind[k]));
  return `<div class="metrics">${metrics.map(([label,v])=>`<div class="metric"><span>${label}</span><strong>${typeof v==='string'?v:number(v)}</strong></div>`).join('')}</div>
    ${alerts(m.alerts,m.observedAt)}
    <section class="panel diagnostics"><div class="panel-head"><h2>Outbox by message type</h2>
      <span>${number(m.accepted)} relay accepted · ${number(m.failed)} failed</span></div>
      ${rows.join('')||'<div class="empty">No retained jobs</div>'}
      <p>Workers remove completed jobs seven days after creation. Relay acceptance does not guarantee inbox delivery.</p>
    </section>
    <div class="split">${panel('Mail worker',info('Heartbeat',m.alerts.includes('worker_stale')?badge('Stale','warn'):badge('Online','ok'))+
      info('Last seen',date(m.workerLastSeen))+info('Unreadable jobs',number(m.unreadable))+
      info('Reset requests awaiting Core',number(m.resetRequests))+info('Oldest reset request',m.resetRequests?age(m.oldestResetSeconds):'—'),'health')}
    ${panel('SMTP relay',info('Last attempt',date(d.lastAttempt))+info('Latest result',relay(d))+
      info('Test inbox',d.testEnabled?'Configured':'Disabled')+info('Last test requested',date(d.testAt))+
      info('Test status',d.testState?label(d.testState):'No test yet'),'email')}</div>
    <div class="account-tools"><a href="#email">Open email settings to run a test ${icon('arrow')}</a></div>`;
}

export function render(route,data,page,query) {
  if(route==='audit') return audit(data,page,query);
  if(route==='mail') return mail(data);
  return health(data);
}
