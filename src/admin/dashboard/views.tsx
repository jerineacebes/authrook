import type {ReactNode} from 'react';

const dates = new Intl.DateTimeFormat(undefined,{month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
export const date = (value?:string|null) => value ? dates.format(new Date(value)) : 'No report';
export const label = (value:string) => value.replaceAll(/[-_]/g,' ').replace(/^./, c=>c.toUpperCase());
export const paths = {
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
export const routes = {
  overview:'Overview', users:'Users', sessions:'Sessions', policy:'Policies', email:'Email', audit:'Audit log', mail:'Email delivery', health:'System health'
};

export function Icon({name}:{name:keyof typeof paths}) {
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24"><path d={paths[name]}/></svg>;
}
export const icon = (name:keyof typeof paths) => <Icon name={name}/>;
export const badge = (value:string,tone='') => <span className={'badge '+tone}>{value}</span>;
export const info = (key:string,value:ReactNode) => <li>{key}<strong>{value}</strong></li>;
export const panel = (title:string,rows:ReactNode,link='') =>
  <section className="panel"><div className="panel-head"><h2>{title}</h2>
    {link && <a href={'#'+link}>View all {icon('arrow')}</a>}</div><ul>{rows}</ul></section>;

export function table(headers:string[],rows:ReactNode[][],empty:string) {
  return <div className="panel scroll"><table>
    <thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.length?rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>):
      <tr><td colSpan={headers.length} className="empty">{empty}</td></tr>}</tbody></table></div>;
}
export function pager(page:number,next?:string|null) {
  return <div className="pager"><span>Page {page+1}</span>
    <button data-action="prev" disabled={!page}>Previous</button>
    <button data-action="next" disabled={!next}>Next</button></div>;
}
