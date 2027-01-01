import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Samples, phases, meetsTargets } from './qualification/metrics.mjs';
import { verifyImage } from '../scripts/check-image.mjs';
import { verifyEvidence } from '../scripts/evidence.mjs';

test('nearest rank tails include failed checks and bound overflow',()=>{
  const samples=new Samples();
  assert.equal(samples.percentile(.5),null);
  for(let i=1;i<=99;i++) samples.add(i-.2,true);
  samples.add(70000,false);
  assert.deepEqual(samples.toJSON(),{requests:100,errors:1,p50:50,p95:95,p99:99});
  assert.equal(samples.percentile(1),15001);
});

const image='sha256:'+'a'.repeat(64);
const scan={highOrCritical:0,secrets:0};
const security={imageId:image,passed:true,components:10,database:'2026-12-31',fs:scan,image:scan};
const metric={requests:1,p95:40,errors:0};
function fixture(full) {
  const loginPaths=Object.fromEntries(['passwordOnly','combined','twoStep','confirmation','coreRead','serverRead']
    .map(name=>[name,{...metric,requests:12}]));
  return {image,loginPaths,profile:full?'full':'short',passed:true,drills:{
    replicaLoss:{elapsedMs:10},connectionExhaustion:{elapsedMs:20},postgresPromotion:{elapsedMs:100,recoveryMs:60,replayFenceVerified:true},
    restore:{elapsedMs:23000,userAndAdminVerified:true,restoreMs:12000,backupAgeAtStopMs:5000}
  },mail:{requested:full?1913:3,accepted:full?1913:3,late:0},phases:phases(full,20).map(p=>{
    const logins=Math.ceil(p.seconds/p.loginInterval),requests=Math.ceil(p.seconds/(2*p.loginInterval));
    return {...p,samples:3,missed:0,logins,requests,maxContainerMiB:42,maxContainerCpuPercent:3,maxCorePoolWaitMs:5,
      session:{...metric,requests:p.seconds*p.rate},password:{...metric,requests:logins},
      endToEnd:{...metric,requests:logins},factor:{...metric,requests:logins},reset:{...metric,requests}};
  })};
}

test('long run requires explicit peak, doubles burst and rejects short evidence',()=>{
  for(const n of [undefined,0,-1,1.5,501]) assert.throws(()=>phases(true,n));
  assert.deepEqual(phases(true,10).map(p=>[p.seconds,p.rate]),[[3600,10],[900,20],[86400,10]]);
  verifyEvidence(fixture(true),security,image,true);
  verifyEvidence(fixture(false),security,image);
  assert.throws(()=>verifyEvidence(fixture(false),security,image,true),/Full/);
});

test('reported success cannot override missing recovery, delayed mail, errors or changed image',()=>{
  for(const change of [
    r=>delete r.loginPaths.serverRead,r=>delete r.phases[0].endToEnd,
    r=>r.drills.restore.userAndAdminVerified=false,r=>r.drills.restore.restoreMs=3600001,
    r=>r.drills.restore.backupAgeAtStopMs=300001,r=>r.drills.postgresPromotion.replayFenceVerified=false,
    r=>r.mail.late=20,r=>r.mail.requested=r.mail.accepted=1,
    r=>r.phases[1].password.requests--,r=>r.phases[0].factor.requests--,r=>r.phases[2].reset.requests--,
    r=>delete r.phases[1].maxCorePoolWaitMs,r=>delete r.drills.replicaLoss.elapsedMs,r=>r.mail.accepted=2,r=>r.image='other',r=>r.phases.pop(),
    r=>r.phases[0].session.p95=100,r=>r.phases[0].missed=1,r=>r.phases[2].password.errors++,
    r=>r.phases[1].session.requests--,r=>r.phases[0].factor.p95=750
  ]) {
    const run=fixture(true);
    change(run);
    assert.throws(()=>verifyEvidence(run,security,image,true));
  }
  assert.equal(meetsTargets({missed:0}),false);
  for(const bad of [{imageId:'other'},{components:0},{fs:{...scan,secrets:1}},{image:{...scan,highOrCritical:1}}])
    assert.throws(()=>verifyEvidence(fixture(false),{...security,...bad},image));
});

test('third-party workflow steps and active Docker bases are immutable',()=>{
  for(const file of ['ci','prepare','release','qualification']) {
    const yaml=readFileSync('.github/workflows/'+file+'.yml','utf8');
    for(const [,ref] of yaml.matchAll(/uses:\s+(\S+)/g))
      if(!ref.startsWith('./')) assert.match(ref,/@[a-f0-9]{40}$/);
  }
  for(const file of ['Dockerfile','compose.yaml','packages/cli/compose.yaml','packages/cli/studio.yaml','packages/cli/demo.yaml',
    'tests/qualification/compose.yaml','deploy/production/compose.yaml','deploy/production/studio.yaml',
    'tests/mail/compose.yaml','tests/production/compose.yaml','.github/workflows/ci.yml']) {
    const source=readFileSync(file,'utf8');
    // The optional database image is inside a GitHub Actions expression.
    if(file.endsWith('ci.yml')) assert.match(source,/image: .*'postgres:17-alpine@sha256:[a-f0-9]{64}'/);
    for(const [,ref] of source.matchAll(/^\s*(?:image:|FROM)\s+(\S+)/gm))
      if(!ref.startsWith('${') && !['scratch','authrook:local'].includes(ref)) assert.match(ref,/@sha256:[\da-f]{64}$/);
  }
});

test('a transferred image must preserve the tested layers, execution settings and revision',()=>{
  const record={layers:['layer'],schema:14,commit:'tested',dirty:false,qualification:fixture(true),security};
  const actual={Os:'linux',Architecture:'amd64',RootFS:{Layers:['layer']},Config:{
    User:'65532:65532',Labels:{'io.authrook.schema':'14','io.authrook.cli':'1',
      'org.opencontainers.image.source':'https://github.com/jerineacebes/authrook'},
    Env:['PATH=/usr/local/bin'],Entrypoint:['authrook'],Cmd:['serve']
  }};
  verifyImage(actual,record,'tested');
  for(const edit of [
    a=>a.RootFS.Layers.push('unreviewed'),a=>a.Config.User='root',a=>a.Config.Env.push('UNEXPECTED=1'),
    a=>a.Config.Entrypoint=['unexpected'],a=>a.Config.Labels['org.opencontainers.image.source']='unexpected',
    a=>a.Config.Cmd=['worker'],a=>a.Config.Labels['io.authrook.schema']='11',a=>a.Architecture='arm64'
  ]) {
    const modified=structuredClone(actual);
    edit(modified);
    assert.throws(()=>verifyImage(modified,record,'tested'));
  }
  assert.throws(()=>verifyImage(actual,record,'other'));
  assert.throws(()=>verifyImage(actual,{...record,dirty:true},'tested'));
});
