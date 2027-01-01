export async function mount(doc,auth,pathname,token) {
  const form=doc.querySelector('form'),error=doc.querySelector('[role=alert]');
  const value=id=>doc.getElementById(id).value;
  const back='<p><a href="/">Back to sign in</a></p>';
  const email='<label for="email">Email</label><input id="email" type="email" placeholder="you@example.test" autocomplete="email" required>';
  const password='<input id="password" type="password" autocomplete="current-password" placeholder="••••••••" required>';
  const code='<input id="code" autocomplete="one-time-code" required>';
  const signup=pathname==='/verify-email';
  function screen(title,body,button,submit,links=back) {
    error.textContent='';
    doc.title=title+' · AuthRook demo';
    form.innerHTML='<h1></h1>'+body+(button?'<button></button>':'')+links;
    form.querySelector('h1').textContent=title;
    const action=form.querySelector('button');
    if(action) action.textContent=button;
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!action || action.disabled) return;
      action.disabled=true;
      error.textContent='';
      try { await submit(); }
      catch(e) { error.textContent=e.message || 'Try again.'; }
      finally { action.disabled=false; }
    };
  }
  async function account() {
    const user=auth.currentUser ?? await auth.getUser();
    if(!user) return login();
    screen('Signed in','<p>Verified account</p><code></code><p>'+(user.mfa?'Multi-factor authentication is active.':'Signed in with a password.')+'</p>',
      'Sign out',async()=>{await auth.signOut();login();},'');
    form.querySelector('code').textContent=user.email;
  }
  function login() {
    screen('Sign in',email+'<label for="password">Password <a href="/?forgot">Forgot password?</a></label>'+password,
      'Continue',async()=>{
        const address=value('email');
        const result=await auth.signIn({email:address,password:value('password')});
        if(result.nextStep==='VERIFY_ENROLLMENT_EMAIL') {
          await auth.requestEnrollment({email:address});
          return screen('Check Mailpit','<p>Open your enrollment link and enter your current password.</p>');
        }
        if(result.signedIn) return account();
        screen('Verify sign-in','<label for="code">Authenticator or recovery code</label>'+code,'Sign in',async()=>{
          const result=await auth.confirmSignIn({code:value('code').trim()});
          if(!result.signedIn) throw Error('Sign-in incomplete. Start again.');
          await account();
        });
      },'<p>New here? <a href="/?signup">Create account</a></p>');
  }
  function requestMail(create) {
    screen(create?'Create account':'Reset password',email,'Send email',async()=>{
      const address=value('email');
      if(create) await auth.signUp({email:address});
      else await auth.requestPasswordReset({email:address});
      screen('Check Mailpit','<p>If eligible, your local inbox will receive a link that expires in 15 minutes.</p>');
    });
  }
  function enroll({secret}) {
    screen('Add an authenticator','<p>Enter this time-based setup key in your authenticator.</p><code></code><label for="code">Six-digit code</label>'+code,
      'Confirm setup',async()=>{
        const {codes}=await auth.confirmEnrollment({code:value('code').trim()});
        screen('Save recovery codes','<p>Store these single-use codes offline before continuing.</p><pre></pre>',
          'I saved my codes',account,'');
        form.querySelector('pre').textContent=codes.join('\n');
      });
    form.querySelector('code').textContent=secret;
  }
  try {
    if(signup || pathname==='/reset-password') {
      if(!token) return screen('Invalid link','<p>Open a fresh email link from Mailpit.</p>');
      if(token==='enroll') return screen('Verify your account','<label for="password">Current password</label>'+password,
        'Set up authenticator',async()=>enroll((await auth.verifyEmail({password:value('password')})).enrollment));
      const policy=await auth.getPolicy();
      return screen(signup?'Verify email':'Reset password','<label for="password">New password · '+
        policy.passwordMinChars+'+ characters</label>'+password.replace('current-password','new-password'),
        signup?'Verify and continue':'Update password',async()=>{
          const input={password:value('password')};
          const result=signup?await auth.verifyEmail(input):await auth.resetPassword(input);
          token=null;
          if(result.enrollment) enroll(result.enrollment);
          else screen('Password updated','<p>Sign in again with your new password.</p>');
        });
    }
    if(doc.location.search==='?forgot') return requestMail(false);
    if(doc.location.search==='?signup') {
      if(!(await auth.getPolicy()).registrationOpen) return screen('Registration closed','<p>New accounts are disabled for this project.</p>');
      return requestMail(true);
    }
    await account();
  } catch(e) {
    screen('Unable to continue','<p>Check that Core is running, then try again.</p>');
    error.textContent=e.message;
  }
}

if(typeof document!=='undefined') {
  const {createClient}=await import('./sdk.mjs');
  const auth=createClient();
  const token=auth.captureEmailLink();
  window.addEventListener('pagehide',()=>document.querySelector('main').replaceChildren());
  window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
  let revalidating=false;
  auth.onAuthStateChange(event=>{
    if(event==='REVALIDATING') {
      revalidating=true;
      document.querySelector('form').replaceChildren();
    } else if((event==='SIGNED_OUT' && location.pathname==='/') || revalidating) {
      revalidating=false;
      if(event==='UNAVAILABLE') document.querySelector('[role=alert]').textContent='Unable to verify your session. Reload to retry.';
      else location.replace('/');
    }
  });
  mount(document,auth,location.pathname,token);
}
