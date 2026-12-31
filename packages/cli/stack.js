import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { installPages } from './local.js';
import { asset, path, read, root, write } from './project.js';

function docker(args,{input,show=false,optional=false}={}) {
  const env={...process.env};
  for(const key of Object.keys(env)) {
    if(/^(COMPOSE_|FERRULATCH_|STUDIO_|DEMO_PORT$|AUTH_PORT$|MAIL_PORT$|DB_PASSWORD$|PUBLIC_ORIGIN$)/i.test(key)) delete env[key];
  }
  const r=spawnSync('docker',args,{cwd:root,env,encoding:'utf8',input,
    shell:false,stdio:show?'inherit':'pipe'});
  if(r.error) throw r.error;
  if(r.status!==0) {
    if(optional) return null;
    // Compose diagnostics and SQL may contain credentials.
    if(/address pools|pool overlaps|subnet/i.test(r.stderr)) throw Error('Docker needs a free private subnet. Use --subnet on init or configure the project network.');
    throw Error('Docker failed during '+(args[0]==='compose'?args.slice(args.lastIndexOf('-f')+2)[0]:args[0])+
      '. Check Docker, pinned images, ports and project settings.');
  }
  return r.stdout?.trim();
}

export function imageId(image,required=true) {
  return docker(['image','inspect','--format','{{.Id}}',image],{optional:!required});
}

export function compatible(image) {
  const labels=docker(['image','inspect','--format','{{json .Config.Labels}}',image],{optional:true});
  const metadata=labels && JSON.parse(labels);
  return metadata?.['io.ferrulatch.cli']==='1' && metadata['io.ferrulatch.schema']==='12';
}

export function ensureImage(image) {
  if(!imageId(image,false)) docker(['pull',image],{show:true});
  if(!compatible(image)) throw Error('Image incompatible with this CLI. Use a matching release or build the current source image.');
}

export function stack(c,envFile='.env',template='compose.yaml') {
  const enabled=c.STUDIO_ENABLED==='yes';
  const args=['compose','-p',c.COMPOSE_PROJECT_NAME,'--env-file',path(envFile),'-f',path(template)];
  if(c.DEMO_PORT) args.push('-f',path('demo.yaml'));
  if(enabled) args.push('-f',path('studio.yaml'));
  const run=(commands,options)=>docker([...args,...commands],options);
  const sql=input=>run(['exec','-T','db','psql','-XqAt','-v','ON_ERROR_STOP=1','-U','ferrulatch','-d','ferrulatch'],{input});
  const db=()=>run(['up','-d','--wait','db']);
  const check=()=>run(['config','--quiet']);
  const stop=()=>run(['stop']);
  const schema=()=>sql("select version,encode(checksum,'hex'),success from public._sqlx_migrations order by version");
  function deployedImage() {
    const container=run(['ps','--all','--quiet','auth']);
    return container ? docker(['inspect','--format','{{.Image}}',container]) : null;
  }
  const migrate=()=>run(['run','--rm','--no-deps','-T','migrate']);
  const removeStudio=()=>run(['rm','--stop','--force','studio','admin-api']);
  const operator=action=>run(['run','--rm','--no-deps','-T','operator','admin-'+action]);
  function disable() {
    removeStudio();
    db();
    if(operator('revoke')!=='revoked') throw Error('Studio revocation was not confirmed.');
    sql('alter role ferrulatch_admin nologin;');
  }
  async function startStudio() {
    sql("\\set password '"+c.STUDIO_DB_PASSWORD+"'\n"+asset('studio.sql'));
    run(['up','-d','--wait','--no-deps','admin-api','studio']);
    await waitFor('Studio',()=>probeStudio(c.STUDIO_PORT));
    const url='https://studio.localhost:'+c.STUDIO_PORT;
    console.log('Studio ready at '+url);
    if(c.STUDIO_TLS==='self-signed') console.log('Self-signed TLS. Trust .ferrulatch/tls/cert.pem for this project before opening Studio.');
    if(sql('select phc is null from studio.owner')==='t') {
      console.log('Set up the owner at '+url+'/setup');
      if(process.stdout.isTTY && sql('select not exists(select from studio.tickets where expires>now()) and not exists(select from studio.pending where expires>now())')==='t')
        console.log('Private setup ticket (10 minutes) '+operator('bootstrap'));
      else console.log('Run ferrulatch studio bootstrap in a private terminal for a new ticket.');
    }
  }
  async function start({migrations=true}={}) {
    check();
    ensureImage(c.FERRULATCH_IMAGE);
    db();
    if(migrations) migrate();
    run(['up','-d','--wait','--no-deps','mail','auth','worker']);
    await waitFor('Core',async()=>{
      const r=await fetch('http://127.0.0.1:'+c.AUTH_PORT+'/health/ready',
        {redirect:'error',signal:AbortSignal.timeout(1500)});
      await r.body?.cancel();
      return r.ok;
    });
    await waitFor('Mail worker',async()=>Boolean(run(['ps','--status','running','-q','worker'])) &&
      sql("select observed>now()-interval '90 seconds' from auth.observations where source='worker'")==='t');
    console.log('Core ready on port '+c.AUTH_PORT+'. Mailpit on port '+c.MAIL_PORT+'.');
    if(c.DEMO_PORT) {
      run(['up','-d','--wait','--no-deps','demo']);
      await waitFor('Demo',async()=>{
        const r=await fetch(c.PUBLIC_ORIGIN+'/api/auth/policy',{redirect:'error',signal:AbortSignal.timeout(1500)});
        return r.ok && typeof (await r.json()).data?.registrationOpen==='boolean';
      });
      console.log('Demo ready at '+c.PUBLIC_ORIGIN+' · Mailpit at http://127.0.0.1:'+c.MAIL_PORT);
    }
    if(enabled) await startStudio();
  }
  return {run,check,stop,db,schema,deployedImage,migrate,start,disable,operator,removeStudio};
}

export function installStudio() {
  installPages('onboarding',['setup.html','setup.js','style.css']);
  write('studio.conf',asset('studio.conf'),0o644);
  // Linux bind mounts retain owner permissions. Run the unprivileged
  // gateway as the local file owner when the host supplies a non-root UID.
  const uid=process.getuid?.() || 101;
  // Reload the gateway when a mounted config or renewed certificate changes.
  const fingerprint=createHash('sha256').update(read('tls/cert.pem')).update(asset('studio.conf')).digest('hex');
  write('studio.yaml',asset('studio.yaml').replace('"101:101"', '"'+uid+':101"')
    .replace('LOCAL_GATEWAY_REVISION',fingerprint));
}

async function waitFor(service,probe) {
  for(let i=0;i<40;i++) {
    if(await probe().catch(()=>false)) return;
    await sleep(300);
  }
  throw Error(service+' did not become ready. Check ferrulatch logs.');
}

function probeStudio(port) {
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,servername:'studio.localhost',ca:read('tls/cert.pem'),
      allowPartialTrustChain:true,headers:{host:'studio.localhost:'+port},path:'/api/admin/me'},res=>{
      res.resume();
      resolve(res.statusCode===401);
    });
    req.on('error',reject);
    req.setTimeout(1500,()=>req.destroy(Error('timeout')));
    req.end();
  });
}
