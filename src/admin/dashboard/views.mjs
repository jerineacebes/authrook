// Only fixed application markup is trusted. Escape every server-provided string.
const escape = value => String(value).replace(/[&<>"']/g,
  ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch]);
const count = value => Number(value).toLocaleString();
const date = value => value ? new Date(value).toLocaleString(undefined,
  {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) : 'No report';
const label = value => escape(value.replaceAll(/[-_]/g,' ').replace(/^./, c=>c.toUpperCase()));
const paths = {
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  users:'M3 21v-2a6 6 0 0 1 12 0v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 4a4 4 0 0 1 0 7 M17 14q4 1 4 7',
  sessions:'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2 M12 17v4 M8 21h8',
  policy:'M12 2 3.5 5.5V11Q4 18 12 22q8-4 8.5-11V5.5Z M8.5 11.5l2.5 2.6 5-5.1',
  audit:'M3 4v6h6 M3.5 10A9 9 0 1 1 5 18 M12 7v5l3 2',
  health:'M2 12h5l3-9 4 18 3-9h5',
  logout:'M10 3H4v18h6 M9 12h12m-5-5 5 5-5 5',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  sun:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon:'M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z',
  arrow:'M4 12h16m-6-6 6 6-6 6',
  refresh:'M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 16 1M4 14a8.5 8.5 0 0 0 16 1',
  menu:'M3 6h18M3 12h18M3 18h18',
  eye:'M2 12Q12-4 22 12 12 28 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hide:'M3 3l18 18M9 5q7-2 13 7l-3 4 M5 8l-3 4q6 9 14 6',
  box:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10M8 4.5l9 5',
  login:'M14 3h6v18h-6M3 12h12m-5-5 5 5-5 5',
  email:'M2 5h20v14H2z M2 6l10 7L22 6',
  mail:'M2 5h20v14H2z M2 6l10 7L22 6',
  check:'m5 12 4 4 10-10'
};
export const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
const brand = `<div class="brand"><img class="light-logo" width="114" height="25" src="/authrook-black.svg" alt="AuthRook"><img class="dark-logo" width="114" height="25" src="/authrook-white.svg" alt="AuthRook"><span>Studio</span></div>`;
const theme = `<div class="theme" role="group" aria-label="Appearance">${['System','Light','Dark'].map((name,i)=>
  `<button type="button" data-theme="${name}" title="${name} theme" aria-label="${name} theme">${icon(['sessions','sun','moon'][i])}</button>`).join('')}</div>`;
const badge = (value, tone='') => `<span class="badge ${tone}">${escape(value)}</span>`;
const spinner = `<span class="spinner" aria-hidden="true"></span>`;

// Contour field framing the private entrance. No remote or animated assets.
const field = `<svg class="field" viewBox="0 0 1440 800" preserveAspectRatio="none" aria-hidden="true">
  <g fill="none" stroke="currentColor" stroke-width=".85">${Array.from({length:62},(_,i)=>
    `<path d="M-50 ${250+i*9} C200 ${40+i*10} 350 ${960-i*5} 700 ${700+i*7} S1200 ${-100+i*13} 1500 ${275+i*9}"/>`).join('')}</g></svg>`;
export function entrance(content) {
  return `<div class="entrance">${field}<header>${brand}${theme}</header><main>${content}</main>
    <footer>${icon('lock')}Private administrator access</footer></div>`;
}
export function signIn(message='', verify=false) {
  return entrance(`<form method="post" id="${verify?'verify':'login'}">
    <div class="emblem">${icon('lock')}</div>
    <h1>${verify?'Verify your identity':'Sign in to Studio'}</h1><p>${verify?'Enter your administrator password and a fresh code. You’ll review the action again before it runs.':'Use your administrator credentials to continue.'}</p>
    <label for="password">Password</label>
    <div class="password"><input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Enter your password">
    <button type="button" data-action="show" aria-label="Show password">${icon('eye')}</button></div>
    <label for="code">Authenticator code</label>
    <input id="code" name="code" required autocomplete="one-time-code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" placeholder="6-digit code">
    <div class="message" role="alert">${escape(message)}</div>
    <button class="primary" type="submit">${verify?'Verify':'Sign in'} ${icon('arrow')}</button>
    ${verify?'<button type="button" class="cancel-verify" data-action="cancel">Cancel</button>':''}
    <details><summary>Need help signing in?</summary><p>Enter a fresh code from your authenticator app. For first-time setup or a lost device, contact the operator of this deployment.</p></details>
  </form>`);
}
export function waiting(text) {
  return `<div role="status" class="loading">${spinner}${escape(text)}</div>`;
}
export function unavailable(logout=false) {
  return `<section class="error" role="alert"><h2>${logout?'Sign-out not confirmed':'Studio is unavailable'}</h2>
    <p>${logout?'Your session may still be active. Reconnect and retry signing out.':'Check your connection to the private server and try again.'}</p>
    <button data-action="${logout?'logout':'retry'}">${icon('refresh')}${logout?'Retry sign-out':'Try again'}</button></section>`;
}

export const routes = {
  overview:'Overview', users:'Users', sessions:'Sessions', policy:'Policies', email:'Email', audit:'Audit log', mail:'Email delivery', health:'System health'
};
export function shell(project, route, content) {
  const nav = key => `<a href="#${key}" ${route===key?'aria-current="page"':''}>${icon(key)}${routes[key]}</a>`;
  return `<div class="layout">
    <aside id="sidebar">${brand}
      <nav aria-label="Studio">
        ${nav('overview')}
        <h2>Authentication</h2>${nav('users')}${nav('sessions')}${nav('policy')}${nav('email')}
        <h2>Monitoring</h2>${nav('audit')}${nav('mail')}${nav('health')}
      </nav>
      <div class="account"><div class="avatar">A</div><div>Administrator<small>Owner</small></div>
        <button class="quiet" data-action="logout" aria-label="Sign out" title="Sign out">${icon('logout')}</button></div>
    </aside>
    <div class="workspace">
      <header><button class="quiet mobile" data-action="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Toggle navigation">${icon('menu')}</button>
        <div class="crumb">${icon('box')}<b title="${escape(project)}">${escape(project.replace(/^https:\/\//,''))}</b><span>/</span>${routes[route]}</div>${theme}</header>
      <main tabindex="-1"><div class="heading"><h1>${route==='overview'?'Project overview':routes[route]}</h1>
        <button data-action="refresh" aria-label="Refresh ${routes[route]}">${icon('refresh')}<span>Refresh</span></button></div>${content}</main>
    </div></div>`;
}

function chart(hours) {
  const maximum = Math.max(4, ...hours.map(h=>h.success+h.denied));
  const step = Math.ceil(maximum/4);
  const tick = h => new Date(h.at).toLocaleTimeString(undefined,{hour:'2-digit', minute:'2-digit',hourCycle:'h23'});
  const total = key => count(hours.reduce((sum,h)=>sum+h[key],0));
  const bars = hours.map((h,i)=>{
    const x = 25+i*30;
    const good = 36*h.success/step, bad = 36*h.denied/step;
    const text = `${date(h.at)} · ${count(h.success)} successful, ${count(h.denied)} denied`;
    return `<g class="bar" tabindex="0" role="img" aria-label="${escape(text)}">
      <rect class="hit" x="${x}" y="5" width="30" height="154"/>
      <rect class="good" x="${x+5}" y="${154-good}" width="20" height="${good}" rx="3"/>
      <rect class="bad" x="${x+5}" y="${154-good-bad}" width="20" height="${bad}" rx="3"/></g>`;
  }).join('');
  return `<section class="panel activity">
    <div class="panel-head"><h2>Sign-in activity</h2><span>Last 24 hours</span></div>
    <div class="legend"><span>Successful <strong>${total('success')}</strong></span><span>Denied <strong>${total('denied')}</strong></span></div>
    <div class="plot"><svg viewBox="0 0 750 183" role="group" aria-label="Hourly sign-ins">
      ${[0,1,2,3,4].map(n=>`<text x="0" y="${158-n*36}">${count(n*step)}</text><path d="M25 ${154-n*36}h720"/>`).join('')}
      ${bars}${hours.map((h,i)=>i%4===0 || i===23?`<text x="${40+i*30}" y="179" text-anchor="middle">${tick(h)}</text>`:'').join('')}
    </svg>${hours.every(h=>!h.success&&!h.denied)?'<span class="empty-chart">No sign-in attempts in this period</span>':''}</div>
  </section>`;
}
function events(items) {
  return items.map(item=>`<li><div class="symbol">${icon(item.outcome==='denied'?'lock':item.actor==='studio'?'policy':'audit')}</div>
    <div>${label(item.action)}<small>${label(item.actor)} · ${label(item.outcome)}</small></div><time>${date(item.at)}</time></li>`).join('');
}
const info = (key, value) => `<li>${escape(key)}<strong>${value}</strong></li>`;
const panel = (title, rows, link='') => `<section class="panel"><div class="panel-head"><h2>${title}</h2>
  ${link?`<a href="#${link}">View all ${icon('arrow')}</a>`:''}</div><ul>${rows||'<li>No records yet</li>'}</ul></section>`;
function services(health) {
  const status = key => health.alerts.includes(key)?badge('Stale','warn'):badge('Online','ok');
  return info('Database',badge('Connected','ok'))+info('Core API',status('core_stale'))+
    info('Mail worker',status('worker_stale'))+info('Backup',health.backupAt?date(health.backupAt):'No report');
}
function overview({overview:o,audit,health}) {
  const total = o.hours.reduce((sum,h)=>sum+h.success,0);
  const metric = (title,value,key,link) => `<a class="metric" href="#${link}"><span>${icon(key)}${title}</span><strong>${count(value)}</strong></a>`;
  return `<div class="metrics">${metric('Total users',o.users,'users','users')}${metric('Active sessions',o.sessions,'sessions','sessions')}
    ${metric('MFA enrolled',o.mfa,'policy','users')}${metric('Sign-ins · 24h',total,'login','audit')}</div>
    ${chart(o.hours)}<div class="split">${panel('Recent activity',events(audit.items.slice(0,4)),'audit')}
    ${panel('System health', info('Overall',health.status==='ok'?badge('Healthy','ok'):badge('Degraded','warn'))+services(health),'health')}</div>`;
}
function table(headers,rows,empty) {
  return `<div class="panel scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.length?rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join(''):
      `<tr><td colspan="${headers.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
}
export {escape, date, table, badge, label, panel, info, overview};

export function pager(page,next) {
  return `<div class="pager"><span>Page ${page+1}</span>
    <button data-action="prev" ${!page?'disabled':''}>Previous</button>
    <button data-action="next" ${!next?'disabled':''}>Next</button></div>`;
}
