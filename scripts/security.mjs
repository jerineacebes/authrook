// No Docker socket or personal files inside the scanner. Only selected inputs
// and the immutable image export are mounted, read only, with networking off.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, rmSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scanner='aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';
const image=process.env.TEST_IMAGE||'authrook:local';
const work=mkdtempSync(join(tmpdir(),'ar-scan-'));
const cache='authrook-trivy-data';
const source=join(work,'source');
const mounts=['-v',cache+':/root/.cache/trivy'];
function run(...args) {
  // A subprocess exception can include partial scanner output, including secrets.
  try {
    return execFileSync('docker',args,{encoding:'utf8',stdio:'pipe',timeout:360000,maxBuffer:33554432});
  } catch (error) {
    throw Error('Docker '+args[0]+' failed during security checks ('+(error.code??error.status)+'). Inspect locally.');
  }
}
const result={scanner,at:new Date().toISOString(),passed:false};
mkdirSync('evidence',{recursive:true});
try {
  result.imageId=run('image','inspect','--format','{{.Id}}',image).trim();
  const files=execFileSync('git',['ls-files','-co','--exclude-standard','-z'],{encoding:'utf8'}).split('\0');
  for(const file of files.filter(f=>f && !/(^|\/)\.authrook(\/|$)/.test(f) && /^(?:brand\/|src\/|migrations\/|deploy\/production\/|packages\/|scripts\/|tests\/|\.github\/|Cargo\.|package(-lock)?\.json|vite\.config\.mjs|Dockerfile|compose\.yaml|init\.mjs)/.test(f))) {
    if(!lstatSync(file,{throwIfNoEntry:false})?.isFile()) continue;
    const target=join(source,file);
    mkdirSync(join(target,'..'),{recursive:true});
    copyFileSync(file,target);
  }
  const archive=join(work,'candidate.tar');
  run('image','save','-o',archive,result.imageId);
  // Never accept a stale DB silently. A refresh failure blocks verification.
  run('run','--rm',...mounts,scanner,'image','--download-db-only','--quiet');
  const base=['run','--rm','--network','none',...mounts,'-v',source+':/source:ro','-v',archive+':/candidate.tar:ro',scanner];
  const options=['--quiet','--offline-scan','--skip-db-update'];
  function scan(...args) {
    const raw=run(...args);
    try { return JSON.parse(raw); }
    catch { throw Error('Invalid scanner output'); }
  }
  const db=scan(...base,'version','--format','json');
  result.database=db.VulnerabilityDB?.UpdatedAt ?? db.vulnerabilityDB?.updatedAt;
  const age=Date.now()-Date.parse(result.database);
  if(!(age>=-3600000 && age<48*3600000)) throw Error('Missing or stale advisory database');
  for(const mode of ['fs','image']) {
    const target=mode==='fs'?['/source']:['--input','/candidate.tar'];
    const report=scan(...base,mode,...options,'--scanners','vuln,secret','--format','json',...target);
    if(report.SchemaVersion!==2 || !report.ArtifactType) throw Error('Unexpected scanner report');
    const rows=report.Results??[];
    if(mode==='fs' && !['cargo','npm'].every(t=>rows.some(r=>r.Type===t)))
      throw Error('Incomplete dependency scan');
    const packages=rows.flatMap(r=>r.Vulnerabilities??[]);
    result[mode]={highOrCritical:packages.filter(v=>['HIGH','CRITICAL'].includes(v.Severity)).length,
      other:packages.filter(v=>!['HIGH','CRITICAL'].includes(v.Severity)).length,
      secrets:rows.reduce((n,r)=>n+(r.Secrets?.length??0),0)};
    // Only package identifiers go into the private triage report.
    writeFileSync('evidence/'+mode+'-advisories.json',JSON.stringify(packages.map(v=>({
      package:v.PkgName,version:v.InstalledVersion,advisory:v.VulnerabilityID,severity:v.Severity,fixed:v.FixedVersion
    })),null,2));
  }
  const inventory=scan(...base,'fs',...options,'--format','cyclonedx','/source');
  if(!inventory.components?.some(c=>c.purl?.startsWith('pkg:cargo/')) ||
     !inventory.components.some(c=>c.purl?.startsWith('pkg:npm/'))) throw Error('Incomplete component inventory');
  writeFileSync('evidence/components.cdx.json',JSON.stringify(inventory,null,2)+'\n');
  result.components=inventory.components.length;
  result.passed=[result.fs,result.image].every(r=>!r.highOrCritical && !r.secrets);
  console.log(JSON.stringify(result));
  if(!result.passed) process.exitCode=1;
} finally {
  writeFileSync('evidence/security.json',JSON.stringify(result,null,2)+'\n');
  rmSync(work,{recursive:true,force:true});
}
