import {escape, date, badge, icon} from './views.mjs';

const controls = [
  ['password_min_chars','Minimum password length',15,64,'characters','Enforced when setting or resetting a password. The maximum is 512 UTF-8 bytes.'],
  ['login_limit','Sign-in limit',4,12,'requests','Per email every ten minutes. Successful requests and both MFA steps count.'],
  ['session_seconds','Session lifetime',300,7200,'seconds','Applies to new application sessions. Existing sessions keep their expiry.']
];
const names={signup:'Email verification',reset:'Password reset'};
const verifyButton='<button data-action="verify-settings" type="button">Verify to edit</button>';
const footer=recent=>`<div class="save-row"><span role="alert"></span>${recent?
  '<button type="submit" class="commit">Review changes</button>':verifyButton}</div>`;

function policy(p,recent) {
  return `<form class="panel settings" id="policy" method="post">
    <div class="panel-head"><h2>Authentication policy</h2><span>Revision ${escape(p.revision)}</span></div>
    <fieldset ${recent?'':'disabled'}>
    <label class="rule"><span>Allow registration<small>Closing registration cancels outstanding signup links. Existing users can still sign in and recover access.</small></span>
      <input type="checkbox" name="registration_open" role="switch" ${p.registration_open?'checked':''}></label>
    ${controls.map(([key,title,min,max,unit,hint])=>`<label class="rule">
      <span>${title}<small>${hint}</small></span>
      <span class="numeric"><input name="${key}" type="number" min="${min}" max="${max}" required value="${escape(p[key])}">
        <small>${min}–${max} ${unit}</small></span></label>`).join('')}
    </fieldset>${footer(recent)}
  </form>`;
}

function delivery({delivery:d,mail:m}) {
  const relay=!d.workerOnline?'Worker offline':m.unreadable>0?'Missing mail key':
    !d.lastAttempt?'Untested':!d.recent?'No recent result':
    d.lastResult==='accepted'?'Relay accepted':d.lastResult==='permanent'?'Relay rejected':'Temporary failure';
  const status=badge(relay,relay==='Relay accepted'?'ok':'warn');
  const last=d.testAt?`${escape(names[d.testKind])} · revision ${escape(d.testRevision)} · ${escape(d.testState)} · ${date(d.testAt)}`:'No test yet';
  return `<section class="panel delivery">
    <div class="panel-head"><h2>Delivery readiness</h2><a href="#mail">Monitor delivery ${icon('arrow')}</a></div>
    <dl class="facts">
      <div><dt>Last SMTP attempt</dt><dd>${date(d.lastAttempt)}</dd></div>
      <div><dt>Pending</dt><dd>${escape(m.pending)}</dd></div>
      <div><dt>Retrying</dt><dd>${escape(m.retry)}</dd></div>
      <div><dt>Oldest pending</dt><dd>${escape(m.oldestSeconds)} seconds</dd></div>
    </dl>
    <div class="probe">${status} <b>Last test</b> ${last}<small>${!d.testEnabled?'The operator must configure a test address on the worker.':
      'Tests go only to the operator’s test inbox. Refresh to check results. Relay acceptance does not guarantee inbox delivery.'}</small></div>
  </section>`;
}

function editor(data,kind,recent) {
  const {delivery:d}=data;
  const current=data.templates[kind], paths=data.paths[kind];
  const path=current.path||paths[0];
  const ready=d.workerOnline && d.testEnabled && !['queued','sending'].includes(d.testState) && !d.retryAfter;
  return `<form method="post" class="settings panel template" id="${kind}" autocomplete="off">
    <div class="panel-head"><h2>${names[kind]}</h2><span>Revision ${escape(current.revision)}</span></div>
    <fieldset ${recent?'':'disabled'}>
      <label>Application path
        <select name="destination" required>
          ${paths.includes(path)?'':'<option value="">Choose an approved path</option>'}
          ${paths.map(p=>`<option value="${escape(p)}" ${p===path?'selected':''}>${escape(p)}</option>`).join('')}
        </select>
      </label>
      <label>Subject<input required maxlength="100" name="subject" value="${escape(current.subject)}"></label>
      <label>Message<textarea name="body" required rows="6" maxlength="1200">${escape(current.body)}</textarea></label>
      <small>Use plain text with one {{link}} on its own line. No HTML, other links or extra placeholders.</small>
    </fieldset>
    ${footer(recent)}
    <div class="probe"><small>${d.retryAfter?'Test cooldown active. Refresh after '+escape(d.retryAfter)+' seconds.':'Tests use the saved version.'}</small>
      <button type="button" data-test="${kind}" ${ready && recent?'':'disabled'}>${icon('mail')}Send test</button></div>
  </form>`;
}

export function render(route,data,recent) {
  return route==='policy'?policy(data,recent):delivery(data)+
    `<div class="editors">${editor(data,'signup',recent)}${editor(data,'reset',recent)}</div>`;
}

function diff(p,fields) {
  const payload={revision:p.revision};
  const changes=[];
  const open=fields.registration_open.checked;
  if(open!==p.registration_open) {
    payload.registration_open=open;
    changes.push(open?'Open registration':'Close registration and invalidate all pending signup links. Reopening will not restore them.');
  }
  for(const [name,title,min,max,unit] of controls) {
    const n=Number(fields[name].value);
    if(!Number.isInteger(n)|| n<min || n>max) throw Error(title+' must be between '+min+' and '+max+'.');
    if(n!==p[name]) {
      payload[name]=n;
      changes.push(`${title} · ${p[name]} → ${n} ${unit}`);
    }
  }
  if(!changes.length) throw Error('No policy changes to save.');
  return {path:'policy',payload,title:'Update authentication policy?',summary:changes.map(line=>`<p>${escape(line)}</p>`).join('')};
}

export function prepare(data,form,origin,test=false) {
  if(form.id==='policy') return diff(data,form.elements);
  const kind=form.id, fields=form.elements;
  const current=data.templates[kind], paths=data.paths[kind];
  const path=fields.destination.value, subject=fields.subject.value, body=fields.body.value;
  const payload={kind,revision:current.revision};
  const changed=subject!==current.subject || body!==current.body || path!==(current.path||paths[0]);
  if(!paths.includes(path)) throw Error('Choose an approved path.');
  if(test && changed) throw Error('Save or discard your edits before sending a test.');
  if(!test && !changed) throw Error('No template changes to save.');
  const prose=s=>/^[\p{L}\p{N} .,!?()’'-]*$/u.test(s) && !/\.+[^. ]/u.test(s);
  const size=s=>new TextEncoder().encode(s).length;
  if(!subject.trim() || size(subject)>100 || !prose(subject)) throw Error('Use a plain subject up to 100 bytes without links or placeholders.');
  if(size(body)>1200 || body.split('{{link}}').length!==2 ||
    !body.split('\n').every(line=>line==='{{link}}'||prose(line))) {
    throw Error('Use up to 1200 bytes of plain text and a single {{link}} line. Use basic punctuation only.');
  }
  const preview=body.replace('{{link}}',()=>origin+path+'#studio-test');
  const summary=`<p>${escape(names[kind])} · ${test?'Send a synthetic message to the operator’s test inbox.':'Only new jobs will use this version.'}</p>
    <div class="preview"><strong>${escape(subject)}</strong><pre>${escape(preview)}</pre></div>
    <small>The sample link cannot authenticate anyone.</small>`;
  if(!test) Object.assign(payload,{path,template:{subject,body}});
  return {path:test?'email/test':'email',payload,title:test?'Send test email?':'Publish this template?',summary};
}

export function review({title,summary,path}) {
  return `<form class="panel review" id="confirm" method="post"><h2>${title}</h2>${summary}
    <div class="account-tools"><button type="button" data-action="cancel">Cancel</button>
    <button class="commit" type="submit">${path==='email/test'?'Send test':'Save changes'}</button></div></form>`;
}

export async function save(get,edit) {
  const result=await get(edit.path,edit.payload);
  if(edit.path==='email/test' && result.queued===true) return 'Test queued. Refresh to check the relay result.';
  if(result.revision===edit.payload.revision+1) return 'Saved revision '+result.revision+'.';
  throw Error('Unconfirmed change');
}
