// The project operation lock covers the complete transition. A single private,
// atomically published intent owns every write until the last rename completes.
import { hash } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { config, path, read, write } from './project.js';

const journal='transition.json';
const allowed=new Set(['.env','compose.yaml','studio.yaml','studio.conf','previous.json']);
export const pending=()=>existsSync(path(journal));
export const current=name=>existsSync(path(name))?read(name):null;
export const fingerprint=value=>value===null?null:hash('sha256',value);

export function transition(files,afterWrite=()=>{}) {
  if(pending()) throw Error('Recover the pending operation first.');
  const project=config(read('.env')).COMPOSE_PROJECT_NAME;
  const changes=Object.entries(files).map(([name,value])=>{
    if(!allowed.has(name)) throw Error('Unknown upgrade file.');
    return {name,value,before:fingerprint(current(name))};
  });
  write(journal,JSON.stringify({project,changes}));
  afterWrite(journal);
  recover(afterWrite);
}

export function recover(afterWrite=()=>{}) {
  if(!pending()) return;
  let intent;
  try { intent=JSON.parse(read(journal)); }
  catch { throw Error('Invalid transition journal. Restore the project from backup.'); }
  const {project,changes}=intent;
  if(!Array.isArray(changes) || project!==config(read('.env')).COMPOSE_PROJECT_NAME ||
      config(changes.find(c=>c.name==='.env')?.value??'').COMPOSE_PROJECT_NAME!==project)
    throw Error('Wrong project in transition journal. Restore the original project.');
  const seen=new Set();
  for(const {name,value,before} of changes) {
    if(!allowed.has(name) || seen.has(name) ||
        !(typeof value==='string' || (value===null && name==='previous.json')))
      throw Error('Invalid journal entry. Restore the original project.');
    seen.add(name);
    const active=current(name);
    if(active!==value && fingerprint(active)!==before)
      throw Error('Project modified during interrupted operation. Restore the original project.');
  }
  for(const {name,value} of changes) {
    if(current(name)===value) continue;
    if(value===null) unlinkSync(path(name));
    else write(name,value,name==='studio.conf'?0o644:0o600);
    afterWrite(name);
  }
  unlinkSync(path(journal));
}
