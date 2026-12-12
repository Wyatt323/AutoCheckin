// Runs only against a caller-supplied test PostgreSQL server; creates/drops its own DB.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const net = require('node:net');
const { createDatabase, scopedStore } = require('../database');
const { createScheduler } = require('../checkin_scheduler');
const { createRunHistory } = require('../run_history');

(async () => {
  if (!process.env.AUTOCHECKIN_TEST_DATABASE_URL) { console.log('PostgreSQL integration skipped: set AUTOCHECKIN_TEST_DATABASE_URL'); return; }
  const { Pool } = require('pg');
  const admin = new Pool({connectionString:process.env.AUTOCHECKIN_TEST_DATABASE_URL});
  const name = 'autocheckin_test_' + randomUUID().replaceAll('-','');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'autocheckin-db-integration-'));
  const url = new URL(process.env.AUTOCHECKIN_TEST_DATABASE_URL); url.pathname = '/' + name;
  let store, server;
  const stopServer = async () => { if (server) { const stopped = new Promise(r => server.once('close',r)); server.kill(); await stopped; server = null; } };
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const config = {telegram:{users:[{name:'Legacy',session:'offline',api_id:123,api_hash:'offline-secret',bot_groups:{button:['@first_bot'],command:[]},checkin_schedules:[]}]},ai:{model:'',providers:[]},automations:{schedules:[],forwards:[]}};
    fs.writeFileSync(path.join(root,'config.json'),JSON.stringify(config));
    fs.writeFileSync(path.join(root,'offline.session'),'fake-offline-session');
    fs.writeFileSync(path.join(root,'.checkin-schedule-state.json'),JSON.stringify({claimed:{},pending:[],events:[],planned:{}}));
    fs.writeFileSync(path.join(root,'.automation-state.json'),JSON.stringify({sent:{old:'done'},claimed:{},planned:{}}));
    fs.mkdirSync(path.join(root,'logs')); fs.writeFileSync(path.join(root,'logs/run-history.json'),JSON.stringify({records:[]}));
    const digest = createHash('sha256').update('offline').digest('hex');
    fs.mkdirSync(path.join(root,'.account-profiles')); fs.writeFileSync(path.join(root,'.account-profiles',digest+'.json'),JSON.stringify({userId:'123456',dcId:2,avatar:null,updatedAt:'2026-10-07T00:00:00Z'}));
    fs.mkdirSync(path.join(root,'.bot-discovery')); fs.writeFileSync(path.join(root,'.bot-discovery',digest+'.json'),JSON.stringify({'@old_bot':{bot:'@old_bot',mode:'command',command:'/checkin'}}));
    const fileAuth = await require('../user_auth').createUserAuth({dataDir:root,password:'offline'});
    const migratedUser = await fileAuth.add('migrated_user');
    await fileAuth.updateAdministrator('pg_admin');
    fs.writeFileSync(path.join(root,'.notifications.json'),JSON.stringify({settings:{enabled:false,token:'123456:db_notification_token_123456',chatId:'321'},jobs:[]}));
    fs.writeFileSync(path.join(root,'.system-settings.json'),JSON.stringify({telegram:{api_id:789,api_hash:'system-db-hash'},ai:{model:'system-db-model',providers:[{name:'System DB',base_url:'https://example.invalid/v1',api_key:'system-db-key'}]}}));
    const migratedDirectory = path.join(root,'.user-workspaces',migratedUser.id);
    fs.mkdirSync(migratedDirectory,{recursive:true});
    fs.writeFileSync(path.join(migratedDirectory,'config.json'),JSON.stringify({telegram:{users:[]},ai:{providers:[]},automations:{schedules:[],forwards:[]},migrationSentinel:true}));
    const connectStore = () => createDatabase({dataDir:root,parseConfig:JSON.parse,pool:new Pool({connectionString:url.href})});
    fs.writeFileSync(path.join(root,'.automation-state.json'),'{invalid');
    await assert.rejects(connectStore(), 'invalid legacy JSON must abort the whole migration');
    fs.writeFileSync(path.join(root,'.automation-state.json'),JSON.stringify({sent:{old:'done'},claimed:{},planned:{}}));
    store = await connectStore();
    assert.equal(store.read('migration:files-v1').imported,6);
    assert.equal(store.read('profile:'+digest).userId,'123456');
    assert.equal(store.read('automation-state').sent.old,'done');
    assert.equal(store.read('web-users')[0].id,migratedUser.id);
    assert.equal(store.read('admin-profile').username,'pg_admin');
    assert.equal(store.read('notifications').settings.chatId,'321','file notification settings migrate into PostgreSQL');
    assert.equal(store.read('system-settings').ai.model,'system-db-model','system settings file migrates transactionally');
    assert.equal(store.read(`tenant:${migratedUser.id}:config`).migrationSentinel,true,'file users and their configuration migrate together');
    const changed = structuredClone(store.read('config')); changed.telegram.users[0].name='Database';
    await store.write('config',changed); await store.close(); store=null;
    fs.writeFileSync(path.join(root,'config.json'),JSON.stringify({...config,backupMustStay:true}));
    store=await connectStore(); assert.equal(store.read('config').telegram.users[0].name,'Database','restart cannot overwrite with old JSON');
    const localPython = path.join(__dirname,'../.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
    const python = process.env.PYTHON_BIN || (fs.existsSync(localPython) ? localPython : process.platform==='win32'?'python':'python3');
    const result=spawnSync(python,['-c',"import storage, automation_worker; config=storage.read_document('config'); assert config['telegram']['users'][0]['name']=='Database'; storage.write_document('discovery:'+'"+digest+"', {'@new_bot':{'bot':'@new_bot','mode':'button'}}); automation_worker.save_sent({'python':'done'}); print('Python PostgreSQL read/write PASS')"],{cwd:path.join(__dirname,'..'),env:{...process.env,DATABASE_URL:url.href,PYTHONIOENCODING:'utf-8'},encoding:'utf8',timeout:20000});
    assert.equal(result.status,0,result.stderr); console.log(result.stdout.trim());
    await store.refresh('discovery:'+digest); assert.equal(store.read('discovery:'+digest)['@new_bot'].mode,'button');
    await store.refresh('automation-state'); assert.equal(store.read('automation-state').sent.python,'done');
    const executions=[];
    const scheduleConfig={telegram:{users:[{session:'offline',bot_schedules:{'@first_bot':{enabled:true,time:'09:30'}}}]}};
    const options={root,store,readConfig:()=>scheduleConfig,isBusy:()=>false,now:()=>new Date('2027-01-01T01:30:00Z'),runAccount:async(account,bot)=>executions.push([account,bot])};
    await createScheduler(options).tick(); await createScheduler(options).tick(); assert.deepEqual(executions,[['offline','@first_bot']]);
    const history=createRunHistory(root,store); const record=history.create('offline','scheduled'); record.state='completed'; record.bot='@first_bot';
    record.botResults=[{account:'offline',bot:'@first_bot',name:'first_bot',note:'database remark',status:'success',result:'🎉 签到成功'}];await history.flush();
    assert.equal((await store.refresh('run-history')).records[0].bot,'@first_bot');
    await store.close(); store=null;
    const socket=net.createServer(); await new Promise(r=>socket.listen(0,'127.0.0.1',r)); const port=socket.address().port; await new Promise(r=>socket.close(r));
    const base=`http://127.0.0.1:${port}`;
    const launch=async()=>{
      server=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env:{...process.env,DATABASE_URL:url.href,AUTOCHECKIN_DATA_DIR:root,PORT:String(port),PUBLIC_HOST:'127.0.0.1',ADMIN_PASSWORD:'offline-db-web'},stdio:'ignore'});
      for(let i=0;i<80;i++){try{if((await fetch(base+'/api/auth/status')).ok)return;}catch{} await new Promise(r=>setTimeout(r,100));}
      throw Error('Database-backed server did not start');
    };
    const auth=async()=>{const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:'offline-db-web'})});return response.headers.get('set-cookie').split(';')[0];};
    await launch(); let Cookie=await auth();
    let state=await(await fetch(base+'/api/state',{headers:{Cookie}})).json();
    assert.equal(state.config.users[0].name,'Database'); assert.equal(state.config.users[0].profile.userId,'123456'); assert.equal(state.config.users[0].discoveredBots[0].bot,'@new_bot');
    state.config.users[0].bots[0].schedule={enabled:true,time:'23:59'};
    let response=await fetch(base+'/api/config',{method:'POST',headers:{Cookie,'Content-Type':'application/json'},body:JSON.stringify(state.config)});
    assert.equal(response.status,200,await response.text());
    await stopServer(); await launch(); Cookie=await auth();
    state=await(await fetch(base+'/api/state',{headers:{Cookie}})).json();
    assert.equal(state.config.users[0].bots[0].schedule.enabled,true); assert.equal(state.config.users[0].bots[0].schedule.time,'23:59');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,'config.json'))).backupMustStay,true,'legacy backup left untouched');
    response=await fetch(base+'/api/accounts/bots/discovery/reset',{method:'POST',headers:{Cookie,'Content-Type':'application/json'},body:JSON.stringify({account:'offline',bot:'@new_bot'})}); assert.equal(response.status,200);
    const postConfig=async input=>fetch(base+'/api/config',{method:'POST',headers:{Cookie,'Content-Type':'application/json'},body:JSON.stringify(input)});
    const badTime=structuredClone(state.config); badTime.users[0].bots[0].schedule.time='25:00';
    assert.equal((await postConfig(badTime)).status,400,'reject invalid independent time');
    const grouped=structuredClone(state.config); grouped.users[0].botSource='folder'; grouped.users[0].dialogFolder='4'; grouped.users[0].bots=[];
    grouped.users[0].checkinSchedules=[{id:'folder_daily_001',enabled:true,repeat:'daily',time:'23:55'}];
    response=await postConfig(grouped); assert.equal(response.status,200,'folder-only accounts can schedule without a manual bot list');
    const emptyFolder=structuredClone(grouped); emptyFolder.users[0].dialogFolder=''; assert.equal((await postConfig(emptyFolder)).status,400);
    const manual=structuredClone(state.config); manual.users[0].botSource='configured'; manual.users[0].dialogFolder='4';
    response=await postConfig(manual); assert.equal(response.status,200);
    assert.equal((await response.json()).config.users[0].dialogFolder,'','manual source disables a retained folder draft');
    const api=async(path,cookie,input)=>fetch(base+path,{method:input===undefined?'GET':'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},...(input===undefined?{}:{body:JSON.stringify(input)})});
    const userLogin=async(username,password)=>{const response=await api('/api/auth/login','',{username,password});assert.equal(response.status,200);return response.headers.get('set-cookie').split(';')[0];};
    const tenants=[];
    for(const username of ['pg_alice','pg_bob']) {
      response=await api('/api/users',Cookie,{username}); assert.equal(response.status,201);
      const user=(await response.json()).user; const session=await userLogin(username,'a123456');
      assert.equal((await api('/api/state',session)).status,403);
      assert.equal((await api('/api/auth/password',session,{currentPassword:'a123456',newPassword:username+'-secret'})).status,200);
      const config=(await(await api('/api/state',session)).json()).config;
      config.telegram={apiId:123,apiHash:username+'-key'};
      config.telegram.useSystem=true;config.useSystemAI=true;
      config.users=[{sourceIndex:-1,name:username,session:'same_session',useGlobalCredentials:true,bots:[{name:'@first_bot',mode:'command',command:'/sign'}],checkinSchedules:[]}];
      assert.equal((await api('/api/config',session,config)).status,200);
      assert.equal((await api('/api/users',session)).status,403);
      const notification=await fetch(base+'/api/notifications',{method:'PUT',headers:{Cookie:session,'Content-Type':'application/json'},body:JSON.stringify({enabled:false,botToken:'123456:'+username+'_notification_token_123456',chatId:username==='pg_alice'?'111':'222'})});
      assert.equal(notification.status,200);assert.ok(!(await notification.text()).includes('_notification_token_'));
      tenants.push({user,session,username});
    }
    await stopServer(); // Avoid the live runtime flushing stale history over test fixtures.
    store=await connectStore();
    for(const {user,username} of tenants) {
      const scoped=scopedStore(store,`tenant:${user.id}:`);
      assert.equal(scoped.read('config').telegram.users[0].name,username);
      const result=spawnSync(python,['-c',"import storage; c=storage.read_document('config'); assert c['telegram']['users'][0]['name']=='"+username+"'; storage.write_document('profile:shared', {'owner':'"+username+"'}); storage.write_document('automation-state', {'sent':{'shared':'"+username+"'}})"],{cwd:path.join(__dirname,'..'),env:{...process.env,DATABASE_URL:url.href,AUTOCHECKIN_DOCUMENT_PREFIX:`tenant:${user.id}:`,PYTHONIOENCODING:'utf-8'},encoding:'utf8',timeout:20000});
      assert.equal(result.status,0,result.stderr);
      const effective=spawnSync(python,['-c',"import storage; from telegram_credentials import resolve_credentials; c=storage.read_document('config'); assert resolve_credentials(c,{})==(789,'system-db-hash'); assert c['ai']['model']=='system-db-model'; assert c['ai']['providers'][0]['api_key']=='system-db-key'"],{cwd:path.join(__dirname,'..'),env:{...process.env,DATABASE_URL:url.href,AUTOCHECKIN_DOCUMENT_PREFIX:'tenant:'+user.id+':',PYTHONIOENCODING:'utf-8'},encoding:'utf8',timeout:20000});
      assert.equal(effective.status,0,effective.stderr,'Python worker resolves system API/AI through unprefixed PostgreSQL settings');
      assert.equal((await scoped.refresh('profile:shared')).owner,username);
      assert.equal((await scoped.refresh('automation-state')).sent.shared,username);
      const executions=[];
      const scheduleConfig={telegram:{users:[{session:'same_session',checkin_schedules:[{id:'same_rule',enabled:true,repeat:'daily',time:'09:30'}]}]}};
      const opts={root,store:scoped,readConfig:()=>scheduleConfig,isBusy:()=>false,now:()=>new Date('2027-01-01T01:30:00Z'),runAccount:async account=>executions.push(account)};
      await createScheduler(opts).tick(); await createScheduler(opts).tick(); assert.equal(executions.length,1,'each tenant claims same rule independently and persists dedup');
      const tenantHistory=createRunHistory(root,scoped); tenantHistory.appendEvent({account:'same_session',category:'forward',message:username,state:'completed'}); await tenantHistory.flush();
      const checkin=tenantHistory.create('same_session','scheduled');checkin.state='completed';checkin.lines.push({id:1,time:new Date().toISOString(),text:username});
      checkin.botResults=[{account:'same_session',bot:'@first_bot',name:'first_bot',note:username+' remark',status:'success',result:'🎉 签到成功'}];await tenantHistory.flush();
    }
    assert.equal(store.read('profile:shared'),undefined,'worker prefixes cannot alter admin documents');
    assert.ok(!JSON.stringify(store.read('web-users')).includes('pg_alice-secret'));
    await store.close(); store=null;
    await stopServer();await launch();Cookie=await auth();
    for(const {username} of tenants) {
      const session=await userLogin(username,username+'-secret');
      const state=(await(await api('/api/state',session)).json());
      assert.equal(state.config.users[0].name,username);
      assert.equal(state.config.telegram.useSystem,true);assert.equal(state.config.useSystemAI,true);
      assert.equal((await(await api('/api/notifications',session)).json()).notifications.chatId,username==='pg_alice'?'111':'222','tenant notification settings persist in PostgreSQL');
      assert.equal(state.config.system.telegram.apiId,789);
      assert.ok(!JSON.stringify(state.config).includes('system-db-hash') && !JSON.stringify(state.config).includes('system-db-key'));
      const history=(await(await api('/api/runs',session)).json());
      const audit=(await(await api('/api/admin/audit/users/'+tenants.find(item=>item.username===username).user.id,Cookie)).json());
      assert.equal(audit.user.username,username);assert.equal(audit.accounts[0].bots[0].name,'@first_bot');
      assert.equal(audit.records.length,1);assert.equal(audit.records[0].lines[0].text,username,'audit reads durable tenant check-in history');
      assert.equal((await api('/api/admin/audit/users',session)).status,403);
      assert.equal(history.records[0].lines[0].text,username,'tenant history survives PostgreSQL restart');
      assert.equal(history.records.find(record=>record.category==='checkin').botResults[0].note,username+' remark','Bot results and execution-time remarks survive database restart');
      assert.equal(audit.records[0].botResults[0].note,username+' remark');
      assert.ok(!JSON.stringify(history).includes(username==='pg_alice'?'pg_bob':'pg_alice'));
    }
    assert.ok(fs.existsSync(path.join(root,'.web-users.json')),'source registry retained');
    assert.ok(!fs.existsSync(path.join(root,'.user-workspaces',tenants[0].user.id,'config.json')),'PostgreSQL tenant config is persisted in database');
    await stopServer();
    // The test fixture above is a text placeholder, not a SQLite Session.
    fs.unlinkSync(path.join(root,'offline.session'));
    const {createMaintenance}=require('../maintenance');
    const previousUrl=process.env.DATABASE_URL;
    const restoredDb=name+'_restore';
    await admin.query(`CREATE DATABASE ${restoredDb}`);
    try {
      process.env.DATABASE_URL=url.href;
      const manager=createMaintenance(root,randomUUID());
      const data=await manager.execute('backup');
      assert.ok(data.usage.postgres>0);
      const archive=await manager.download(data.files[0].name);
      await assert.rejects(manager.restore(archive,path.join(root,'reject-existing-db')));
      const dest=new URL(url);dest.pathname='/'+restoredDb;process.env.DATABASE_URL=dest.href;
      await manager.restore(archive,path.join(root,'restored'));
      const restored=new Pool({connectionString:dest.href});
      try {
        const values=await restored.query('SELECT key,value FROM autocheckin_documents WHERE key=$1',[`tenant:${tenants[0].user.id}:config`]);
        assert.equal(values.rows[0].value.telegram.users[0].name,tenants[0].username);
      } finally {await restored.end();}
    } finally {
      if(previousUrl===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previousUrl;
      await admin.query(`DROP DATABASE ${restoredDb} WITH (FORCE)`);
    }
    console.log('PostgreSQL integration PASS: atomic migration, source retention, restart, Node/Python state, durable schedules/history, web save/read/reset');
  } finally {
    await stopServer(); if(store) await store.close();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end();
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
