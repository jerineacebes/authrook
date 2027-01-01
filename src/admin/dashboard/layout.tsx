import {memo, type ReactNode} from 'react';
import {routes, Icon} from './views';

export type Route = keyof typeof routes;


const brand = <div className="brand">
  <img className="light-logo" width="114" height="25" src="/authrook-black.svg" alt="AuthRook"/>
  <img className="dark-logo" width="114" height="25" src="/authrook-white.svg" alt="AuthRook"/>
  <span>Studio</span>
</div>;
const theme = <div className="theme" role="group" aria-label="Appearance">
  {(['System','Light','Dark'] as const).map((name,i)=>
    <button key={name} type="button" data-theme={name} title={name+' theme'} aria-label={name+' theme'}>
      <Icon name={(['sessions','sun','moon'] as const)[i]}/>
    </button>)}
</div>;

const Sidebar = memo(function Sidebar({route}:{route:Route}) {
  const nav = (key:Route) => <a href={'#'+key} aria-current={route===key?'page':undefined}>
    <Icon name={key}/>{routes[key]}</a>;
  return <aside id="sidebar">{brand}
    <nav aria-label="Studio">
      {nav('overview')}
      <h2>Authentication</h2>{nav('users')}{nav('sessions')}{nav('policy')}{nav('email')}
      <h2>Monitoring</h2>{nav('audit')}{nav('mail')}{nav('health')}
    </nav>
    <div className="account"><div className="avatar">A</div><div>Administrator<small>Owner</small></div>
      <button className="quiet" data-action="logout" aria-label="Sign out" title="Sign out"><Icon name="logout"/></button>
    </div>
  </aside>;
});

export function Shell({project,route,children}:{project:string;route:Route;children:ReactNode}) {
  return <div className="layout">
    <Sidebar route={route}/>
    <div className="workspace">
      <header><button className="quiet mobile" data-action="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Toggle navigation"><Icon name="menu"/></button>
        <div className="crumb"><Icon name="box"/><b title={project}>{project.replace(/^https:\/\//,'')}</b><span>/</span>{routes[route]}</div>{theme}</header>
      <main tabIndex={-1}><div className="heading"><h1>{route==='overview'?'Project overview':routes[route]}</h1>
        <button data-action="refresh" aria-label={'Refresh '+routes[route]}><Icon name="refresh"/><span>Refresh</span></button></div>{children}</main>
    </div>
  </div>;
}

const Field = memo(function Field() {
  return <svg className="field" viewBox="0 0 1440 800" preserveAspectRatio="none" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth=".85">{Array.from({length:62},(_,i)=>
      <path key={i} d={`M-50 ${250+i*9} C200 ${40+i*10} 350 ${960-i*5} 700 ${700+i*7} S1200 ${-100+i*13} 1500 ${275+i*9}`}/>)}</g>
  </svg>;
});
export function entrance(content:ReactNode) {
  return <div className="entrance"><Field/><header>{brand}{theme}</header><main>{content}</main>
    <footer><Icon name="lock"/>Private administrator access</footer></div>;
}
export function signIn(message='',verify=false) {
  return entrance(<form method="post" id={verify?'verify':'login'}>
    <div className="emblem"><Icon name="lock"/></div>
    <h1>{verify?'Verify your identity':'Sign in to Studio'}</h1><p>{verify?'Enter your administrator password and a fresh code. You’ll review the action again before it runs.':'Use your administrator credentials to continue.'}</p>
    <label htmlFor="password">Password</label>
    <div className="password"><input id="password" name="password" type="password" required autoComplete="current-password" placeholder="Enter your password"/>
    <button type="button" data-action="show" aria-label="Show password"><Icon name="eye"/></button></div>
    <label htmlFor="code">Authenticator code</label>
    <input id="code" name="code" required autoComplete="one-time-code" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" placeholder="6-digit code"/>
    <div className="message" role="alert">{message}</div>
    <button className="primary" type="submit">{verify?'Verify':'Sign in'} <Icon name="arrow"/></button>
    {verify && <button type="button" className="cancel-verify" data-action="cancel">Cancel</button>}
    <details><summary>Need help signing in?</summary><p>Enter a fresh code from your authenticator app. For first-time setup or a lost device, contact the operator of this deployment.</p></details>
  </form>);
}
export function waiting(text:string) {
  return <div role="status" className="loading"><span className="spinner" aria-hidden="true"/>{text}</div>;
}
export function unavailable(logout=false) {
  return <section className="error" role="alert"><h2>{logout?'Sign-out not confirmed':'Studio is unavailable'}</h2>
    <p>{logout?'Your session may still be active. Reconnect and retry signing out.':'Check your connection to the private server and try again.'}</p>
    <button data-action={logout?'logout':'retry'}><Icon name="refresh"/>{logout?'Retry sign-out':'Try again'}</button></section>;
}
