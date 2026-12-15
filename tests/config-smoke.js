const { authenticatePage } = require('./auth-support');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autocheckin-smoke-'));
  let child;
  try {
    fs.copyFileSync(path.join(__dirname, '..', 'telegram_credentials.js'), path.join(directory, 'telegram_credentials.js'));
    fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(directory, 'server.js'));
    fs.copyFileSync(path.join(__dirname, '..', 'login.js'), path.join(directory, 'login.js'));
    fs.copyFileSync(path.join(__dirname, '..', 'automation.js'), path.join(directory, 'automation.js'));
    for (const file of ['database.js', 'account_profiles.js', 'admin_auth.js','user_auth.js','system_settings.js','outgoing_proxy.js','telegram_notifications.js','health_monitor.js','checkin_results.js', 'schedule_time.js', 'run_history.js', 'checkin_scheduler.js']) fs.copyFileSync(path.join(__dirname, '..', file), path.join(directory, file));
    fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({
      telegram: { users: [{ name: 'test', session: 'test', api_id: 123, api_hash: 'secret-hash' }, { name: 'second', session: 'second', api_id: 456, api_hash: 'second-hash' }] },
      ai: { model: 'test-model', providers: [{ name: 'primary', base_url: 'https://example.com/v1', api_key: 'secret-key' }] },
      bot_groups: { button: ['@example_bot'], command: [] }
    }));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [path.join(directory, 'server.js')], { env: { ...process.env, PORT: String(port), PYTHON_BIN:process.env.PYTHON_BIN || path.join(__dirname,'../.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python') }, stdio: 'ignore' });
    let response;
    for (let attempt = 0; attempt < 30; attempt++) {
      try { response = await fetch(`${base}/api/state`); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(response?.ok, 'server started');
    const state = await response.json();
    const statusOnly = await (await fetch(`${base}/api/state?config=0`)).json();
    assert.equal(Object.hasOwn(statusOnly, 'config'), false, 'routine polling omits configuration');
    for (const key of ['run', 'automation', 'checkinScheduler', 'python']) assert.ok(Object.hasOwn(statusOnly, key), key);
    assert.equal(statusOnly.run.state, state.run.state);
    assert.equal(state.config.users[0].bots[0].note, '');
    assert.equal(state.config.users[1].bots[0].name, '@example_bot');
    const accountOnly = structuredClone(state.config);
    accountOnly.providers = [];
    accountOnly.model = '';
    const partial = await fetch(`${base}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(accountOnly) });
    assert.equal(partial.status, 200, 'accounts can be saved before AI setup');
    const stale = await fetch(`${base}/api/config`, {method:'POST',headers:{'X-Config-Version':state.configVersion},body:JSON.stringify(state.config)});
    assert.equal(stale.status,409,'stale tab cannot overwrite another save');
    const staleRule = await fetch(`${base}/api/rules`, {method:'PATCH',headers:{'X-Config-Version':state.configVersion},body:'{}'});
    assert.equal(staleRule.status,409,'stale rule update rejected before validation');
    assert.equal((await (await fetch(`${base}/api/state`)).json()).config.providers.length,0);
    // Force a boundary inside a CJK character instead of relying on network buffering.
    const split=Buffer.from(JSON.stringify({...accountOnly,users:[{...accountOnly.users[0],name:'测试账号'}]}));
    const boundary=split.indexOf(Buffer.from('测'))+1;
    async function* chunks(){yield split.subarray(0,boundary);await new Promise(r=>setTimeout(r,50));yield split.subarray(boundary);}
    const splitSave=await fetch(`${base}/api/config`,{method:'POST',duplex:'half',body:chunks()});
    assert.equal((await splitSave.json()).config.users[0].name,'测试账号');
    const aiOnly = structuredClone(state.config);
    aiOnly.users = [];
    aiOnly.providers[0].apiKey = 'secret-key';
    const aiSaved = await fetch(`${base}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(aiOnly) });
    assert.equal(aiSaved.status, 200, 'AI can be saved before accounts');
    // Restore initial keys before exercising empty-input secret retention.
    state.config.users[0].apiHash = 'secret-hash';
    state.config.users[1].apiHash = 'second-hash';
    state.config.providers[0].apiKey = 'secret-key';
    state.config.users[0].bots[0].note = '每日签到站点 ,} ,] "quoted"';
    state.config.users[0].bots[0].mode = 'command';
    state.config.users[0].bots[0].command = '/checkin';
    state.config.users[0].bots[0].schedule = {enabled:true,time:'09:30:27'};
    assert.deepEqual(state.config.users[0].checkinRetry,{mode:'limited',count:0,interval:30});
    state.config.users[0].checkinRetry = {mode:'limited',count:3,interval:45};
    state.config.users[1].checkinRetry = {mode:'until_success',count:0,interval:60};
    state.config.users[1].bots = [{ name:'@another_bot', mode:'button', command:'/sign', note:'第二账号专属' }];
    state.config.users[0].checkinSchedules.push({ id:'checkin_test_001', enabled:true, repeat:'daily', time:'09:30' });
    state.config.users[1].checkinSchedules.push({ id:'checkin_test_002', enabled:false, repeat:'once', time:'2027-01-02T10:15' });
    state.config.automations.schedules.push({ id:'schedule_test_001', name:' 每日群组问候 ', enabled:true, account:'test', target:'@target_group', repeat:'daily', time:'09:30', message:'测试定时消息' });
    state.config.automations.forwards.push({ id:'forward_test_001', enabled:true, account:'test', source:'@source_group', target:'@target_group' });
    const saved = await fetch(`${base}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.config) });
    assert.equal(saved.status, 200);
    const persisted = JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8'));
    assert.equal(persisted.telegram.users[0].bot_notes['@example_bot'], '每日签到站点 ,} ,] "quoted"');
    assert.equal(persisted.telegram.users[0].bot_schedules['@example_bot'].time,'09:30:27');
    assert.deepEqual(persisted.telegram.users[0].checkin_retry,{mode:'limited',count:3,interval:45});
    assert.deepEqual(persisted.telegram.users[1].checkin_retry,{mode:'until_success',count:0,interval:60});
    assert.deepEqual(persisted.telegram.users[0].bot_groups.command, [{ bot: '@example_bot', command: '/checkin' }]);
    assert.deepEqual(persisted.telegram.users[1].bot_groups.button, ['@another_bot']);
    assert.equal(persisted.bot_groups, undefined);
    assert.equal(persisted.telegram.users[0].api_hash, 'secret-hash');
    assert.equal(persisted.telegram.users[1].api_hash, 'second-hash');
    assert.equal(persisted.ai.providers[0].api_key, 'secret-key');
    assert.equal(persisted.automations.schedules[0].time, '09:30');
    assert.equal(persisted.automations.schedules[0].name, '每日群组问候');
    assert.deepEqual(persisted.automations.forwards, []);
    assert.deepEqual(persisted.automations.forwardPins[0].sources, ['@source_group']);
    assert.equal(persisted.telegram.users[0].checkin_schedules[0].time, '09:30');
    assert.equal(persisted.telegram.users[1].checkin_schedules[0].enabled, false);
    const refreshed = await (await fetch(`${base}/api/state`)).json();
    assert.deepEqual(refreshed.config.users[0].checkinRetry,{mode:'limited',count:3,interval:45});
    for(const retry of [null,[],{mode:'wrong',count:0,interval:30},{mode:'limited',count:-1,interval:30},{mode:'limited',count:101,interval:30},{mode:'limited',count:1.5,interval:30},{mode:'limited',count:0,interval:0},{mode:'limited',count:0,interval:3601}]) {
      const invalidRetry=structuredClone(refreshed.config);invalidRetry.users[0].checkinRetry=retry;
      assert.equal((await fetch(`${base}/api/config`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(invalidRetry)})).status,400);
    }
    assert.equal(refreshed.config.users[0].bots[0].note, '每日签到站点 ,} ,] "quoted"');
    assert.equal(refreshed.config.users[0].bots[0].schedule.time,'09:30:27');
    assert.equal(refreshed.config.users[1].bots[0].name, '@another_bot');
    assert.equal(refreshed.config.automations.schedules[0].message, '测试定时消息');
    assert.equal(refreshed.config.automations.schedules[0].name, '每日群组问候');
    const legacy = structuredClone(persisted);
    delete legacy.automations.schedules[0].name;
    fs.writeFileSync(path.join(directory,'config.json'),JSON.stringify(legacy));
    const legacyView = await (await fetch(`${base}/api/state`)).json();
    assert.equal(legacyView.config.automations.schedules[0].name, '', 'old unnamed rules have an empty editor value');
    fs.writeFileSync(path.join(directory,'config.json'),JSON.stringify(persisted));
    assert.equal(refreshed.config.users[0].checkinSchedules[0].repeat, 'daily');
    const invalid = structuredClone(refreshed.config);
    invalid.automations.forwards.push({ id:'forward_test_002', enabled:true, account:'test', source:'@target_group', target:'@source_group' });
    const rejected = await fetch(`${base}/api/config`, { method:'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify(invalid) });
    assert.equal(rejected.status, 400);
    const invalidDate = structuredClone(refreshed.config);
    invalidDate.users[1].checkinSchedules[0].time = '2027-02-30T10:15';
    const badDateResponse = await fetch(`${base}/api/config`, { method:'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify(invalidDate) });
    assert.equal(badDateResponse.status, 400);
    const disk=()=>JSON.parse(fs.readFileSync(path.join(directory,'config.json'),'utf8'));
    const ruleRequest=(input,method='POST')=>fetch(`${base}/api/rules`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
    const baseline=disk();
    const targets=[
      ['packet',{id:'packet_test_001',name:'独立规则',enabled:false,account:'test',groups:['@test_group']}],
      ['forward',{...refreshed.config.automations.forwardPins[0],name:'只保存此规则'}],
      ['cleanup',{id:'cleanup_test_001',name:'检查',account:'test',group:'@test_group'}],
      ['message',{...refreshed.config.automations.schedules[0],name:'单条消息规则',message:'单条消息'}],
      ['checkin',{...refreshed.config.users[0].checkinSchedules[0],time:'13:15:17'}]
    ];
    for(const [kind,rule] of targets){
      const before=disk(),response=await ruleRequest({kind,id:rule.id,account:kind==='checkin'?'test':undefined,rule});
      assert.equal(response.status,200,await response.clone().text());
      const savedRule=(await response.json()).rule;
      assert.equal(savedRule.id,rule.id);
      if(kind==='message')assert.equal(savedRule.name,rule.name,'single-rule saves preserve the message rule name');
      const after=disk();
      if(kind==='checkin')after.telegram.users[0].checkin_schedules=before.telegram.users[0].checkin_schedules;
      else if(kind==='cleanup'){after.plugins=before.plugins;}
      else {const field={packet:'redPackets',forward:'forwardPins',message:'schedules'}[kind];after.automations[field]=before.automations[field];}
      assert.deepEqual(after,before,`${kind}: unrelated persistent data stays identical`);
      if(kind!=='cleanup') {
        // Preserve legacy or future metadata instead of normalizing sibling rules on a switch.
        const withMetadata=disk();
        const metadataList=kind==='checkin' ? withMetadata.telegram.users[0].checkin_schedules : withMetadata.automations[{packet:'redPackets',forward:'forwardPins',message:'schedules'}[kind]];
        metadataList.find(item=>item.id===rule.id).metadata={label:'preserve on toggle'};
        fs.writeFileSync(path.join(directory,'config.json'),JSON.stringify(withMetadata));
        const beforeToggle=disk(),enabled=savedRule.enabled===false;
        const patch=await ruleRequest({kind,id:rule.id,account:kind==='checkin'?'test':undefined,enabled},'PATCH');
        assert.equal(patch.status,200,await patch.clone().text());
        assert.equal((await patch.json()).rule.enabled,enabled);
        const expected=structuredClone(beforeToggle);
        const list=kind==='checkin' ? expected.telegram.users[0].checkin_schedules : expected.automations[{packet:'redPackets',forward:'forwardPins',message:'schedules'}[kind]];
        list.find(item=>item.id===rule.id).enabled=enabled;
        assert.deepEqual(disk(),expected,`${kind}: switch changes only committed enabled state`);
        assert.equal((await ruleRequest({kind,id:rule.id,account:kind==='checkin'?'test':undefined,enabled:savedRule.enabled},'PATCH')).status,200);
        assert.deepEqual(disk(),beforeToggle,`${kind}: switch is reversible`);
      }
    }
    assert.deepEqual(disk().ai,baseline.ai,'AI secrets remain unchanged');
    assert.equal(disk().telegram.users[0].api_hash,'secret-hash');
    const committed=disk();
    for(const input of [{kind:'packet',id:'packet_test_001',enabled:'false'},{kind:'packet',id:'missing_rule',enabled:false},{kind:'packet',id:'packet_test_001',enabled:false,rule:targets[0][1]},{kind:'cleanup',id:'cleanup_test_001',enabled:false},{kind:'checkin',id:'checkin_test_001',account:'unknown',enabled:false}]) {
      assert.equal((await ruleRequest(input,'PATCH')).status,400);assert.deepEqual(disk(),committed,'invalid switch leaves saved config intact');
    }
    for(const input of [{kind:'packet',id:'packet_test_001',rule:{...targets[0][1],account:'unknown'}},{kind:'packet',id:'packet_test_001',rule:{...targets[0][1],id:'mismatch'}},{kind:'unknown',id:'packet_test_001',rule:targets[0][1]}]){
      assert.equal((await ruleRequest(input)).status,400);assert.deepEqual(disk(),committed,'failed save preserves disk');
    }
    for(const [kind,rule] of targets)assert.equal((await ruleRequest({kind,id:rule.id,account:kind==='checkin'?'test':undefined},'DELETE')).status,200);
    assert.equal(disk().automations.redPackets.length,0);
    assert.equal(disk().telegram.users[0].checkin_schedules.length,0);
    assert.deepEqual(disk().telegram.users[1],baseline.telegram.users[1]);
    assert.equal((await ruleRequest({kind:'packet',id:'packet_test_001'},'DELETE')).status,400);
    // An offline scheduled execution is linked to its plan, including after reload.
    fs.writeFileSync(path.join(directory,'test.session'),'offline fixture');
    fs.writeFileSync(path.join(directory,'allinone.py'),'import time\nprint("offline scheduled task",flush=True)\ntime.sleep(1.5)\n');
    const plan={id:'scoped_plan_001',enabled:true,repeat:'once',time:new Date(Date.now()+28800000+2000).toISOString().slice(0,19)};
    assert.equal((await ruleRequest({kind:'checkin',id:plan.id,account:'test',rule:plan})).status,200);
    let scheduled;
    for(let i=0;i<100;i++){
      const logs=await(await fetch(`${base}/api/runs?account=test&category=checkin&ruleId=${plan.id}`)).json();
      scheduled=logs.records[0];
      if(scheduled?.state==='running'){
        assert.equal((await ruleRequest({kind:'checkin',id:plan.id,account:'test',rule:plan})).status,400,'running task prevents config changes');
        assert.equal((await ruleRequest({kind:'checkin',id:plan.id,account:'test',enabled:false},'PATCH')).status,400,'running task prevents switch changes');
        break;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(scheduled?.ruleId,plan.id);
    assert.equal(scheduled?.trigger,'scheduled');
    for(let i=0;i<50;i++){
      const logs=await(await fetch(`${base}/api/runs?ruleId=${plan.id}`)).json();
      if(logs.records[0]?.state==='completed')break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    const history=JSON.parse(fs.readFileSync(path.join(directory,'logs/run-history.json'),'utf8'));
    assert.equal(history.records.find(run=>run.id===scheduled.id)?.ruleId,plan.id,'scheduled rule ID persists with history');
    assert.equal(history.records.find(run=>run.id===scheduled.id)?.state,'completed');
    const shared = {telegram:{users:[{session:'one'},{session:'two'}]},
      bot_groups:{button:['@shared_bot'],command:[{bots:['@another_bot'],command:'/checkin'}]}};
    fs.writeFileSync(path.join(directory,'config.json'),JSON.stringify(shared));
    const beforeDelete = await (await fetch(base+'/api/state')).json();
    const removeShared = () => fetch(base+'/api/config',{method:'DELETE',headers:{'X-Config-Version':beforeDelete.configVersion},
      body:JSON.stringify({kind:'bot',account:'one',sourceIndex:0,bot:'@shared_bot'})});
    assert.equal((await removeShared()).status,200);
    assert.equal((await removeShared()).status,409,'stale delete rejected');
    const afterDelete = await (await fetch(base+'/api/state')).json();
    assert.deepEqual(afterDelete.config.users[0].bots.map(bot=>[bot.name,bot.command]),[['@another_bot','/checkin']]);
    assert.deepEqual(afterDelete.config.users[1],beforeDelete.config.users[1]);
    console.log('配置检查通过：旧配置迁移、五类规则独立保存/删除、密钥保留、失败不改数据、签到计划日志归属');
  } finally {
    child?.kill();
    if (directory.startsWith(path.resolve(os.tmpdir()) + path.sep)) fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
