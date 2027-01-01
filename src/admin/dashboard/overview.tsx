import {Fragment, type ReactNode} from 'react';
import {type Route} from './layout';
import {date,Icon,label} from './views';

type Hour = {at:string;success:number;denied:number};
export type Dashboard = {
  overview: {users:number;sessions:number;mfa:number;hours:Hour[]};
  health: {status:string;alerts:string[];backupAt:string|null};
  audit: {items:{actor:string;action:string;outcome:string;at:string}[]};
};
const ticks = new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const count = new Intl.NumberFormat().format;

function Chart({hours}:{hours:Hour[]}) {
  const step = Math.ceil(Math.max(4,...hours.map(h=>h.success+h.denied))/4);
  const total = (key:'success'|'denied') => count(hours.reduce((sum,h)=>sum+h[key],0));
  return <section className="panel activity">
    <div className="panel-head"><h2>Sign-in activity</h2><span>Last 24 hours</span></div>
    <div className="legend"><span>Successful <strong>{total('success')}</strong></span><span>Denied <strong>{total('denied')}</strong></span></div>
    <div className="plot"><svg viewBox="0 0 750 183" role="group" aria-label="Hourly sign-ins">
      {[0,1,2,3,4].map(n=><Fragment key={n}><text x="0" y={158-n*36}>{count(n*step)}</text><path d={'M25 '+(154-n*36)+'h720'}/></Fragment>)}
      {hours.map((h,i)=>{
        const x=25+i*30, good=36*h.success/step, bad=36*h.denied/step;
        const text=`${date(h.at)} · ${count(h.success)} successful, ${count(h.denied)} denied`;
        return <Fragment key={h.at}>
          <g className="bar" tabIndex={0} role="img" aria-label={text}>
            <rect className="hit" x={x} y="5" width="30" height="154"/>
            <rect className="good" x={x+5} y={154-good} width="20" height={good} rx="3"/>
            <rect className="bad" x={x+5} y={154-good-bad} width="20" height={bad} rx="3"/>
          </g>
          {(i%4===0||i===23)&&<text x={x+15} y="179" textAnchor="middle">{ticks.format(new Date(h.at))}</text>}
        </Fragment>;
      })}
    </svg>{hours.every(h=>!h.success&&!h.denied)&&<span className="empty-chart">No sign-in attempts in this period</span>}</div>
  </section>;
}

export function Overview({overview:o,audit,health}:Dashboard) {
  const total = o.hours.reduce((sum,h)=>sum+h.success,0);
  const metric = (title:string,value:number,key:Route|'login',link:Route) =>
    <a className="metric" href={'#'+link}><span><Icon name={key}/>{title}</span><strong>{count(value)}</strong></a>;
  const panel = (title:string,link:Route,rows:ReactNode) =>
    <section className="panel"><div className="panel-head"><h2>{title}</h2>
      <a href={'#'+link}>View all <Icon name="arrow"/></a></div><ul>{rows}</ul></section>;
  const status = (ok:boolean,good='Online',bad='Stale') =>
    <span className={'badge '+(ok?'ok':'warn')}>{ok?good:bad}</span>;
  return <>
    <div className="metrics">{metric('Total users',o.users,'users','users')}{metric('Active sessions',o.sessions,'sessions','sessions')}
      {metric('MFA enrolled',o.mfa,'policy','users')}{metric('Sign-ins · 24h',total,'login','audit')}</div>
    <Chart hours={o.hours}/>
    <div className="split">
      {panel('Recent activity','audit',audit.items.length?audit.items.map((item,i)=>
        <li key={i}><div className="symbol"><Icon name={item.outcome==='denied'?'lock':item.actor==='studio'?'policy':'audit'}/></div>
          <div>{label(item.action)}<small>{label(item.actor)} · {label(item.outcome)}</small></div><time>{date(item.at)}</time></li>
      ):<li>No records yet</li>)}
      {panel('System health','health',<>
        <li>Overall<strong>{status(health.status==='ok','Healthy','Degraded')}</strong></li>
        <li>Database<strong>{status(true,'Connected')}</strong></li>
        <li>Core API<strong>{status(!health.alerts.includes('core_stale'))}</strong></li>
        <li>Mail worker<strong>{status(!health.alerts.includes('worker_stale'))}</strong></li>
        <li>Backup<strong>{date(health.backupAt)}</strong></li>
      </>)}
    </div>
  </>;
}
