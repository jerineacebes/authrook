import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { meetsTargets, phases } from '../tests/qualification/metrics.mjs';

export function verifyEvidence(run,security,image,full=false) {
  if(!/^sha256:[a-f0-9]{64}$/.test(image) || run.image!==image || security.imageId!==image)
    throw Error('Image evidence mismatch');
  if(!security.passed || !security.components || !Number.isFinite(Date.parse(security.database)) || ![security.image,security.fs].every(r=>
      r?.highOrCritical===0 && r.secrets===0)) throw Error('Security gate failed');
  const restore=run.drills?.restore;
  if(!run.passed || !['replicaLoss','connectionExhaustion','postgresPromotion','restore'].every(k=>run.drills?.[k]?.elapsedMs>0) ||
      !(run.drills.postgresPromotion.recoveryMs>0) ||
      !run.drills.postgresPromotion?.replayFenceVerified || !restore?.userAndAdminVerified ||
      !(restore.restoreMs>0 && restore.restoreMs<=3600000 && restore.backupAgeAtStopMs>=0 && restore.backupAgeAtStopMs<=300000))
    throw Error('Missing recovery evidence or missed recovery target');
  if(!['short','full'].includes(run.profile) || (full && run.profile!=='full'))
    throw Error('Full qualification required');
  const schedule=phases(run.profile==='full',run.phases[0]?.rate);
  const paths=['passwordOnly','combined','twoStep','confirmation','coreRead','serverRead'];
  if(!paths.every(name=>{
    const sample=run.loginPaths?.[name];
    return sample?.requests===12 && sample.errors===0 && sample.p95>0 && sample.p95<15001;
  })) throw Error('Incomplete login path measurements');
  let messages=0;
  if(run.phases.length!==3 || !schedule.every(({name,seconds,rate,loginInterval},i)=>{
    const p=run.phases[i];
    const logins=Math.ceil(seconds/loginInterval), resets=Math.ceil(seconds/(2*loginInterval));
    messages+=resets;
    return p.name===name && p.seconds===seconds && p.rate===rate && p.loginInterval===loginInterval &&
      p.session.requests===seconds*rate && p.password.requests===logins && p.factor.requests===logins &&
      p.endToEnd?.requests===logins && p.endToEnd.errors===0 && p.endToEnd.p95>0 &&
      p.reset.requests===resets && p.logins===logins && p.requests===resets &&
      p.samples>0 && [p.maxContainerMiB,p.maxContainerCpuPercent,p.maxCorePoolWaitMs].every(n=>Number.isFinite(n) && n>=0) &&
      meetsTargets(p);
  })) throw Error('Incomplete workload or missed target');
  if(!(run.mail?.requested===messages && run.mail.requested===run.mail.accepted &&
      Number.isInteger(run.mail.late) && run.mail.late>=0 && run.mail.late/run.mail.accepted<=.01)) throw Error('Mail target missed');
}
const json=file=>JSON.parse(readFileSync(file));
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const command=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'}).trim();

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const image=process.env.TEST_IMAGE||'authrook:local';
  const id=command('docker','image','inspect','--format','{{.Id}}',image);
  const qualification=json('evidence/qualification.json'), security=json('evidence/security.json');
  verifyEvidence(qualification,security,id,process.argv.includes('--full'));
  const version=json('packages/cli/package.json').version;
  const files=['','-client','-server','-deployment'].map(part=>'authrook'+part+'-'+version+'.tgz');
  const commit=command('git','rev-parse','HEAD');
  const dirty=Boolean(command('git','status','--porcelain'));
  if(process.env.GITHUB_ACTIONS && (dirty || process.env.GITHUB_SHA!==commit)) throw Error('Unexpected source revision');
  const layers=JSON.parse(command('docker','image','inspect','--format','{{json .RootFS.Layers}}',image));
  const record={commit,dirty,version,schema:14,layers,qualification,security,
    scope:'Synthetic only. Independent security review and deployment approvals required.'};
  writeFileSync('dist/qualification.json',JSON.stringify(record,null,2)+'\n');
  copyFileSync('evidence/components.cdx.json','dist/components.cdx.json');
  files.push('qualification.json','components.cdx.json');
  if(process.argv.includes('--export')) files.push('image.tar.gz');
  writeFileSync('dist/TESTED_SHA256SUMS',files.map(file=>digest('dist/'+file)+'  '+file+'\n').join(''));
  console.log('Verified '+qualification.profile+' synthetic evidence for '+id);
}
