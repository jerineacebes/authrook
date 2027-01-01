import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { installPages } from './local.js';
import { interactive, stage } from './terminal.js';
import { asset, path, read, root, write } from './project.js';

function docker(args,{input,show=false,optional=false,project}={}) {
  const env={...process.env};
  for(const key of Object.keys(env)) {
    if(/^(COMPOSE_|AUTHROOK_|STUDIO_|DEMO_PORT$|AUTH_PORT$|MAIL_PORT$|DB_PASSWORD$|PUBLIC_ORIGIN$)/i.test(key)) delete env[key];
  }
  // Supply only validated project settings, including file-backed keys.
  for(const [name,value] of Object.entries(project??{}))
    if(/^AUTHROOK_(IMAGE|KEY|ADMIN_KEY|MAIL_KEY|(VERIFY|RESET)_(PATH|ALTERNATES))$/.test(name))
      env[name]=value;
  const r=spawnSync('docker',args,{cwd:root,env,encoding:'utf8',input,
    shell:false,stdio:show?'inherit':'pipe'});
  if(r.error) throw r.error;
  if(r.status!==0) {
    if(optional) return null;
    // Compose diagnostics and SQL may contain credentials.
    if(/cannot connect|failed to connect|is the docker daemon running/i.test(r.stderr))
      throw Error('Cannot reach Docker. Start the engine, then run authrook doctor.');
    if(/port is already allocated|ports are not available|address already in use/i.test(r.stderr))
      throw Error('A project port is busy. Free the port before retrying authrook start.');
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
  return metadata?.['io.authrook.cli']==='1' && metadata['io.authrook.schema']==='13';
}

export function ensureImage(image) {
  if(!imageId(image,false)) docker(['pull',image],{show:true});
  if(!compatible(image)) throw Error('Image incompatible with this CLI. Use a matching release or build the current source image.');
}

export function stack(c,envFile='.env',template='compose.yaml',overlay='studio.yaml') {
  const enabled=c.STUDIO_ENABLED==='yes';
  const args=['compose','-p',c.COMPOSE_PROJECT_NAME,'--env-file',path(envFile),'-f',path(template)];
  if(c.DEMO_PORT) args.push('-f',path('demo.yaml'));
  if(enabled) args.push('-f',path(overlay));
  const run=(commands,options)=>docker([...args,...commands],{...options,project:c});
  const sql=input=>run(['exec','-T','db','psql','-XqAt','-v','ON_ERROR_STOP=1','-U','authrook','-d','authrook'],{input});
  function storage(required=false) {
    const project=c.COMPOSE_PROJECT_NAME;
    const volume=project+'_database';
    const name='storage.json';
    const recorded=existsSync(path(name))?read(name):null;
    const label=docker(['volume','inspect','--format','{{index .Labels "com.docker.compose.project"}}',volume],{optional:true});
    if(!label && !required && !recorded && !run(['ps','-aq','db'])) return;
    if(label!==project) throw Error('Missing or unrecognized project volume. Restore it before continuing.');
    const container=run(['ps','-aq','db']);
    if(container && docker(['inspect','--format','{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}',container])!==volume)
      throw Error('Unexpected database mount. Check the original project.');
    const identity=JSON.stringify({project,volume,network:project+'_default'});
    if(recorded && recorded!==identity) throw Error('Project storage changed. Restore the original settings.');
    if(!recorded) write(name,identity);
  }
  const db=()=>{
    storage();
    run(['up','-d','--wait','db']);
    storage(true);
  };
  const check=()=>run(['config','--quiet']);
  const stop=()=>{storage();run(['stop']);};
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
    sql('alter role authrook_admin nologin;');
  }
  async function startStudio(showAddresses) {
    sql("\\set password '"+c.STUDIO_DB_PASSWORD+"'\n"+asset('studio.sql'));
    run(['up','-d','--wait','--no-deps','admin-api','studio']);
    await waitFor('Studio',()=>probeStudio(c.STUDIO_PORT));
    const url='https://studio.localhost:'+c.STUDIO_PORT;
    if(showAddresses) console.log('Studio ready at '+url);
    if(c.STUDIO_TLS==='self-signed') console.log('Self-signed TLS. Trust .authrook/tls/cert.pem for this project before opening Studio.');
    if(sql('select phc is null from studio.owner')==='t') {
      console.log('Set up the owner at '+url+'/setup');
      if(interactive && sql('select not exists(select from studio.tickets where expires>now()) and not exists(select from studio.pending where expires>now())')==='t')
        console.log('Private setup ticket (10 minutes) '+operator('bootstrap'));
      else console.log('Run authrook studio bootstrap in a private terminal for a new ticket.');
    }
  }
  async function start({migrations=true,showAddresses=true}={}) {
    stage('Checking Compose settings and image compatibility');
    check();
    ensureImage(c.AUTHROOK_IMAGE);
    stage('Starting PostgreSQL');
    db();
    if(migrations) {
      stage('Applying database migrations');
      migrate();
    }
    stage('Starting the Auth API, mail worker and Mailpit');
    run(['up','-d','--wait','--no-deps','mail','auth','worker']);
    await waitFor('Core',async()=>{
      const r=await fetch('http://127.0.0.1:'+c.AUTH_PORT+'/health/ready',
        {redirect:'error',signal:AbortSignal.timeout(1500)});
      await r.body?.cancel();
      return r.ok;
    });
    await waitFor('Mail worker',async()=>Boolean(run(['ps','--status','running','-q','worker'])) &&
      sql("select observed>now()-interval '90 seconds' from auth.observations where source='worker'")==='t');
    if(showAddresses) console.log('Core ready on port '+c.AUTH_PORT+'. Mailpit on port '+c.MAIL_PORT+'.');
    if(c.DEMO_PORT) {
      run(['up','-d','--wait','--no-deps','demo']);
      await waitFor('Demo',async()=>{
        const r=await fetch(c.PUBLIC_ORIGIN+'/api/auth/policy',{redirect:'error',signal:AbortSignal.timeout(1500)});
        return r.ok && typeof (await r.json()).data?.registrationOpen==='boolean';
      });
      if(showAddresses) console.log('Demo ready at '+c.PUBLIC_ORIGIN+' - Mailpit at http://127.0.0.1:'+c.MAIL_PORT);
    }
    if(enabled) await startStudio(showAddresses);
  }
  return {run,check,stop,db,storage,schema,deployedImage,migrate,start,disable,operator,removeStudio};
}

export function studioOverlay() {
  // Linux bind mounts retain owner permissions. Run the unprivileged
  // gateway as the local file owner when the host supplies a non-root UID.
  const uid=process.getuid?.() || 101;
  // Reload the gateway when a mounted config or renewed certificate changes.
  const fingerprint=createHash('sha256').update(read('tls/cert.pem')).update(asset('studio.conf')).digest('hex');
  return asset('studio.yaml').replace('"101:101"', '"'+uid+':101"')
    .replace('LOCAL_GATEWAY_REVISION',fingerprint);
}

export function installStudio() {
  installPages('onboarding',['setup.html','setup.js','style.css']);
  write('studio.conf',asset('studio.conf'),0o644);
  write('studio.yaml',studioOverlay());
}

async function waitFor(service,probe) {
  stage('Checking '+service+' readiness');
  for(let i=0;i<40;i++) {
    if(await probe().catch(()=>false)) return;
    await sleep(300);
  }
  throw Error(service+' did not become ready. Check authrook logs.');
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
