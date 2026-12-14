const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {createMaintenance} = require('../maintenance');
const {createScheduler} = require('../checkin_scheduler');
const {createRunHistory} = require('../run_history');
const {createAdminAuth} = require('../admin_auth');
const {createUserAuth} = require('../user_auth');

async function verifyStorage(root) {
  const key=randomUUID(),manager=createMaintenance(root,key);
  const python=process.env.PYTHON_BIN || path.resolve('.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const user=path.join(root,'.user-workspaces',randomUUID());
  fs.mkdirSync(user,{recursive:true});
  const filename=path.join(user,'demo.session');
  const sqlite=code=>{
    const result=spawnSync(python,['-c',code,filename],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
  };
  sqlite(`import sys,sqlite3\ndb=sqlite3.connect(sys.argv[1])\ndb.execute('create table test(data text)')\ndb.execute("insert into test values('offline')")\ndb.commit()`);
  fs.writeFileSync(path.join(root,'config.json'),'{"test":"only offline data"}');
  fs.writeFileSync(path.join(root,'.env'),'exclude me');
  const jobs=path.join(user,'.cleanup-jobs');fs.mkdirSync(jobs);
  const reports=[];
  for(const entry of [{phase:'completed'},{phase:'scanning'},{phase:'interrupted',pendingRestoreId:'1'},{phase:'cancelled',restorePending:2}]) {
    const file=path.join(jobs,randomUUID());reports.push(file);
    fs.writeFileSync(file+'.json',JSON.stringify(entry));fs.utimesSync(file+'.json',1,1);
    fs.writeFileSync(file+'.xlsx','sample');
  }
  await manager.execute('settings',{keep:1,days:7,daily:false,cleanup:false});
  const first=await manager.execute('backup');assert.equal(first.usage.eligible,1);
  const second=await manager.execute('backup');assert.equal(second.files.length,1);
  await assert.rejects(manager.download(first.files[0].name));await assert.rejects(manager.download('../.env'));
  const archive=await manager.download(second.files[0].name);
  const restored=path.join(root,'new-data');
  await assert.rejects(createMaintenance(root,randomUUID()).restore(archive,restored));
  assert.ok(!fs.existsSync(restored));
  await manager.restore(archive,restored);
  assert.ok(!fs.existsSync(path.join(restored,'.env')));
  assert.equal(fs.readFileSync(path.join(restored,'config.json'),'utf8'),'{"test":"only offline data"}');
  assert.equal(spawnSync(python,['-c',`import sys,sqlite3\nassert sqlite3.connect(sys.argv[1]).execute('select data from test').fetchone()==('offline',)`,path.join(restored,path.relative(root,filename))]).status,0);
  await assert.rejects(manager.restore(archive,restored));
  await manager.execute('clean');
  for(const [index,file] of reports.entries()) for(const suffix of ['.json','.xlsx']) assert.equal(fs.existsSync(file+suffix),index!==0);
}
async function verifyScheduler(root) {
  const rule={id:'daily_001',repeat:'daily',time:'08:20'};
  const key=JSON.stringify(['demo',rule.id,'2026-10-12']);
  const launching={key,account:'demo',ruleId:rule.id};
  assert.equal(createRunHistory(root).hasOccurrence(key),null,'missing file is inconclusive');
  for(const saved of [undefined,{}, {records:[{id:'malformed'}]}]) {
    assert.equal(createRunHistory(root,{read:()=>saved}).hasOccurrence(key),null,'missing or invalid database history');
  }
  assert.equal(createRunHistory(root,{read:()=>({records:[]})}).hasOccurrence(key),false,'valid empty history');
  let now=Date.parse('2026-10-12T00:20:00Z'),runs=0;
  for(const history of [true,null,false]) {
    let state={claimed:{[key]:'reserved'},launching};
    const options={root,readConfig:()=>({telegram:{users:[{session:'demo',checkin_schedules:[rule]}]}}),now:()=>new Date(now),isBusy:()=>false,
      store:{read:()=>state,write:async(_,next)=>{state=structuredClone(next);}},hasStarted:()=>history,
      runAccount:async()=>{if(++runs===1)throw Object.assign(Error('storage temporarily offline'),{beforeLaunch:true});}};
    await createScheduler(options).tick();
    if(history!==false){assert.equal(runs,0);continue;}
    assert.equal(runs,1);now+=9000;await createScheduler(options).tick();assert.equal(runs,1);
    now+=1000;await createScheduler(options).tick();await createScheduler(options).tick();assert.equal(runs,2);
  }
}
async function verifyLogs(root) {
  const history=createRunHistory(root);
  for(let i=0;i<1000;i++)history.appendEvent({category:'message',account:'demo',message:'模拟日志'.repeat(12)});
  const all=history.snapshot({cursor:'initial'});
  const idle=history.snapshot({cursor:all.cursor});assert.ok(idle.unchanged);
  history.appendEvent({category:'message',account:'other',message:'new'});
  const next=history.snapshot({cursor:all.cursor});assert.equal(next.records.length,1);assert.equal(next.first,1);
  assert.equal(history.snapshot({cursor:next.cursor,account:'demo'}).records.length,999);
  await history.flush();assert.equal(createRunHistory(root).snapshot({cursor:next.cursor}).delta,false);
  console.log('Log response bytes (full / idle / one event):',...[all,idle,next].map(data=>Buffer.byteLength(JSON.stringify(data))));
}
async function verifyAuth(root) {
  const request={socket:{remoteAddress:'127.0.0.1'},headers:{}};
  const admin=createAdminAuth({password:'test-only',totpSecret:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',now:()=>59000});
  const input={password:'test-only',code:'287082'};
  assert.equal(admin.login(request,input,false).status,200);
  assert.equal(admin.login(request,input,false).status,401,'TOTP replay');
  let now=100;const auth=await createUserAuth({dataDir:root,password:'test',now:()=>now});
  const user=await auth.add('user01',{initialPassword:'new-secret'});
  const login=async()=>auth.login(request,{username:user.username,password:'new-secret'},false);
  const r1=await login(),r2=await login();
  const req=r=>({...request,headers:{cookie:r.cookie.split(';')[0]}});
  assert.equal(auth.security(req(r2)).sessions.length,2);
  assert.equal(auth.security(req(r2),true).sessions.length,1);assert.equal(auth.identity(req(r1)),null);
  now+=86400001;
  const expired=await login();
  assert.equal(expired.status,401);assert.match(expired.error,/已过期/);assert.equal(expired.cookie,undefined);
  const invalid=await auth.login(request,{username:user.username,password:'wrong'},false);
  assert.equal(invalid.status,401);assert.doesNotMatch(invalid.error,/已过期/);
  await auth.resetPassword(user.id);
  const renewed=await auth.login(request,{username:user.username,password:'a123456'},false);
  await auth.changePassword(req(renewed),{currentPassword:'a123456',newPassword:'permanent-test'});
  await auth.flushLoginHistory();
  now+=86400001;
  const restarted=await createUserAuth({dataDir:root,password:'test',now:()=>now});
  const normal=await restarted.login(request,{username:user.username,password:'permanent-test'},false);
  assert.equal(normal.status,200);assert.equal(normal.user.mustChangePassword,false);
  await restarted.flushLoginHistory();
  // A slow audit write must not hold up either login path or reorder the history.
  let release,timer;
  const pending=new Promise(resolve=>{release=resolve;});
  const docs=new Map();
  const store={read:key=>docs.get(key),write:async(key,value)=>{
    if(key==='login-history')await pending;
    docs.set(key,structuredClone(value));
  }};
  const slow=await createUserAuth({dataDir:root,store,password:'test',now:()=>now});
  const member=await slow.add('member');
  try {
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('login blocked by history')),3000);});
    const signIn=(username,password)=>Promise.race([slow.login(request,{username,password},false),deadline]);
    assert.equal((await signIn('admin','test')).status,200);
    assert.equal((await signIn('member','wrong')).status,401);
    const ok=await signIn('member','a123456');
    assert.equal(ok.status,200);
    assert.deepEqual(slow.security(req(ok)).history.map(e=>e.success),[true,false]);
    assert.equal(docs.has('login-history'),false);
  } finally {clearTimeout(timer);release();await slow.flushLoginHistory();}
  assert.deepEqual(docs.get('login-history')[member.id].map(e=>e.success),[true,false]);
  assert.equal(docs.get('login-history').admin.length,1);
}
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-operations-'));
  try {await verifyStorage(root);await verifyScheduler(root);await verifyLogs(root);await verifyAuth(root);console.log('Storage, recovery, log cursors, and authentication PASS');}
  finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:4});}
})().catch(error=>{console.error(error);process.exitCode=1;});
