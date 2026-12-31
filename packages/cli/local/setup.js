export function onboard(doc,send) {
  const form=doc.querySelector('form'), error=doc.querySelector('[role=alert]');
  const value=id=>doc.getElementById(id).value;
  let grant;
  form.onsubmit=async event=>{
    event.preventDefault();
    const button=form.querySelector('button');
    if(button.disabled) return;
    button.disabled=true;
    error.textContent='';
    try {
      const route=grant?'confirm':'setup';
      const input=grant?{grant,password:value('password'),code:value('code')}:{ticket:value('ticket')};
      const response=await send('/api/admin/'+route,{method:'POST',credentials:'same-origin',redirect:'error',
        headers:{'content-type':'application/json'},body:JSON.stringify(input)});
      if(!response.ok) {
        error.textContent=response.status===429?'Too many attempts. Wait and try again.':grant?
          'Check the password and code. If setup expired, issue a new ticket and reload.':
          'Ticket rejected. Check your terminal or issue a fresh ticket.';
        return;
      }
      const {data}=await response.json();
      if(!grant) {
        if(!data?.grant || !data.secret) throw Error();
        grant=data.grant;
        form.innerHTML='<h1>Add an authenticator</h1><p>Enter this setup key in your authenticator as a time-based account. Finish within five minutes.</p><code></code>'+
          '<label for="password">Owner password · 20+ characters</label><input type="password" id="password" minlength="20" autocomplete="new-password" required>'+
          '<label for="code">Authenticator code</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required><button>Activate owner</button>';
        form.querySelector('code').textContent=data.secret;
        doc.getElementById('password').focus();
      } else {
        if(data?.codes?.length!==8) throw Error();
        grant=undefined;
        form.onsubmit=null;
        form.innerHTML='<h1>Save recovery codes</h1><p>Store all eight codes offline now. Each works once. Sign in with the next authenticator code.</p><pre></pre><p><a href="/">I saved my codes. Sign in →</a></p>';
        form.querySelector('pre').textContent=data.codes.join('\n');
      }
    } catch {
      error.textContent='Could not confirm the result. Check Studio before requesting another ticket.';
    } finally { button.disabled=false; }
  };
}
if(typeof document!=='undefined') {
  onboard(document,fetch);
  window.addEventListener('pagehide',()=>document.querySelector('main').replaceChildren());
  window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
}
