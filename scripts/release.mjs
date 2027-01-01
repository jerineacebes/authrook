import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const run=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'}).trim();
const git=(...args)=>run('git',...args);
const versionPattern=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function parse(version) {
  const match=versionPattern.exec(version);
  assert(match,'Invalid release version: '+version);
  const parts=match.slice(1).map(n=>Number(n));
  assert(parts.every(Number.isSafeInteger));
  return parts;
}
export function compare(a,b) {
  const other=parse(b);
  for(const [i,n] of parse(a).entries()) if(n!==other[i]) return n-other[i];
  return 0;
}
export function bump(title) {
  const match=/^([a-z]+)(?:\([^)]+\))?(!)?:\s/i.exec(title);
  if(match?.[2]) return 'major';
  switch(match?.[1].toLowerCase()) {
    case 'docs': case 'test': case 'ci': case 'chore': case 'style': return null;
    case 'feat': return 'minor';
    default: return 'patch';
  }
}

export function isMajor(version) {
  const [major,minor,patch]=parse(version);
  return major>0 && minor===0 && patch===0;
}

export function nextVersion(latest,kind) {
  assert(['first-major','major','minor','patch'].includes(kind));
  if(!latest) {
    assert.notEqual(kind,'first-major','Publish 0.2.0 before requesting 1.0.0');
    return '0.2.0';
  }
  const [major,minor,patch]=parse(latest);
  if(kind==='first-major') {
    assert.equal(major,0,'After 1.0.0 use a breaking PR for a major release');
    return '1.0.0';
  }
  if(kind==='major' && major>0) return [major+1,0,0].join('.');
  if(kind==='patch') return [major,minor,patch+1].join('.');
  return [major,minor+1,0].join('.');
}

export function stamp(root,version,source,previousLog) {
  parse(version);
  const read=file=>readFileSync(join(root,file),'utf8');
  const write=(file,content)=>writeFileSync(join(root,file),content);
  const current=read('Cargo.toml').match(/^version = "([^"]+)"/m)[1];
  parse(current);
  for(const file of ['Cargo.toml','Cargo.lock']) {
    const before=read(file);
    const pattern=/(name = "authrook"\r?\nversion = ")([^"]+)"/;
    assert.equal(before.match(pattern)?.[2],current);
    write(file,before.replace(pattern,(_,prefix)=>prefix+version+'"'));
  }
  const lock=JSON.parse(read('package-lock.json'));
  for(const dir of ['cli','client','server']) {
    const path='packages/'+dir, file=path+'/package.json';
    const manifest=JSON.parse(read(file));
    assert.equal(manifest.version,current);
    assert.equal(lock.packages[path].version,current);
    lock.packages[path].version=manifest.version=version;
    write(file,JSON.stringify(manifest,null,2)+'\n');
  }
  write('package-lock.json',JSON.stringify(lock,null,2)+'\n');
  for(const file of ['README.md','docs/install.md']) write(file,read(file).replaceAll(current,version));
  const repo='https://github.com/jerineacebes/authrook';
  const heading='## ['+version+']('+repo+'/releases/tag/v'+version+')';
  const log=read('CHANGELOG.md');
  const marker='## Unreleased';
  assert(log.includes(marker));
  const entry='- '+source+'\n';
  // The first candidate may already have a hand-written release section.
  if(log.includes(heading)) write('CHANGELOG.md',log.replace(heading,heading+'\n\n'+entry));
  else {
    const history=(previousLog||log).split(marker)[1].trimStart();
    write('CHANGELOG.md',log.split(marker)[0]+marker+'\n\n'+heading+'\n\n'+entry+'\n'+history);
  }
}

export function releaseTags() {
  return git('tag','--list','v*').split('\n').map(t=>t.slice(1))
    .filter(v=>versionPattern.test(v)).sort(compare);
}

function output(key,value) {
  appendFileSync(process.env.GITHUB_OUTPUT,key+'='+value+'\n');
}

export function mergedPull(pulls,repo,sha) {
  return pulls.find(p=>p.merged_at&&p.base.ref==='main'&&p.base.repo.full_name===repo&&p.merge_commit_sha===sha);
}

export async function prepare(api=(path)=>JSON.parse(run('gh','api',path))) {
  const {GITHUB_EVENT_NAME:event,GITHUB_SHA:sha,GITHUB_REPOSITORY:repo}=process.env;
  assert.equal(repo,'jerineacebes/authrook');
  assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(git('rev-parse','HEAD'),sha);
  const firstMajor=event==='workflow_dispatch';
  let kind='first-major',source='First major release of AuthRook.';
  if(!firstMajor) {
    assert.equal(event,'push');
    let pr;
    for(let i=0;i<4&&!pr;i++) {
      if(i) await new Promise(resolve=>setTimeout(resolve,5000));
      const pulls=api('repos/'+repo+'/commits/'+sha+'/pulls');
      pr=mergedPull(pulls,repo,sha);
    }
    if(!pr) return console.log('No merged PR for this push. Verification only.');
    kind=bump(pr.title);
    if(!kind) return console.log('Maintenance-only PR. Verification only.');
    // Keep the title plain text in both Markdown and GitHub release notes.
    const title=pr.title.replace(/[^\p{L}\p{N} .,:/()!+-]/gu,' ').replace(/\s+/g,' ').trim();
    source=title+' ([#'+pr.number+'](https://github.com/'+repo+'/pull/'+pr.number+'))';
  }
  // Legacy prereleases never participate in the regular version sequence.
  const latest=releaseTags().at(-1);
  assert.equal(git('rev-parse','origin/main'),sha,'Use the latest main revision for version allocation');
  if(latest && git('rev-parse','v'+latest+'^')===sha && (!firstMajor || latest==='1.0.0')) {
    console.log('Already allocated v'+latest+'. Retry the original Publish run if needed.');
    return;
  }
  if(latest && isMajor(latest)) {
    // A reserved major tag is not proof that the required review succeeded.
    const release=api('repos/'+repo+'/releases/tags/v'+latest);
    assert(release.tag_name==='v'+latest && !release.prerelease && !release.draft,
      'Complete the pending major release before allocating a follow-up');
  }
  const version=nextVersion(latest,kind);
  const previous=latest ? git('show','v'+latest+':CHANGELOG.md')+'\n' : undefined;
  output('major',String(isMajor(version)));
  stamp('.',version,source,previous);
  output('tag','v'+version);
  output('create','true');
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(process.argv[2]==='prepare') await prepare();
  else {
    const version=process.env.GITHUB_REF_NAME.slice(1);
    parse(version);
    assert.equal(process.env.GITHUB_REF,'refs/tags/v'+version);
    assert.equal(JSON.parse(readFileSync(join(process.env.GITHUB_WORKSPACE||'.','packages/cli/package.json'))).version,version);
    assert.equal(git('rev-parse','v'+version+'^{commit}'),process.env.GITHUB_SHA);
    if(process.argv[2]==='guard') {
      const latest=releaseTags().at(-1);
      assert.equal(version,latest,'A newer release exists. Refusing to move a distribution channel backwards.');
    } else if(process.argv[2]==='plan') {
      output('major',String(isMajor(version)));
    } else throw Error('Unknown release command');
  }
}
