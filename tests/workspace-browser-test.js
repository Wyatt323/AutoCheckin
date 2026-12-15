// Real web UI against a temporary file store. No authorized accounts or network workers.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process');
const {authenticatePage}=require('./auth-support');
(async()=>{
  if(!process.env.PLAYWRIGHT_MODULE)return;
  const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-workspace-browser-'));
  let server,browser;
  try {
    const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));
    const port=socket.address().port;await new Promise(r=>socket.close(r));
    const url=`http://127.0.0.1:${port}`;
    const users=['alice','bob'].map(session=>({session,name:session,api_id:123,api_hash:'offline',bots:['@offline_bot'],checkin_schedules:[1,2].map(n=>({id:'routine_'+n,enabled:false,repeat:'daily',time:'09:45:00'}))}));
    users[1].checkin_schedules[0].enabled=true;
    const original={telegram:{users},ai:{providers:[]},automations:{schedules:[],forwards:[]}};
    const file=path.join(dir,'config.json');fs.writeFileSync(file,JSON.stringify(original));
    server=spawn(process.execPath,[path.resolve('server.js')],{env:{...process.env,BIND_HOST:'127.0.0.1',AUTOCHECKIN_DATA_DIR:dir,PORT:String(port),BACKUP_KEY:require('node:crypto').randomUUID()},stdio:'ignore'});
    for(let i=0;i<60;i++){try{if((await fetch(url+'/api/auth/status')).ok)break;}catch{}await new Promise(r=>setTimeout(r,80));}
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
    const page=await browser.newPage({viewport:{width:1366,height:950},reducedMotion:'reduce'}),errors=[];
    page.setDefaultTimeout(7500);page.on('pageerror',error=>errors.push(error.message));
    const shot=async label=>{if(process.env.AUTOCHECKIN_TEST_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.AUTOCHECKIN_TEST_SCREENSHOT_DIR,label+'.png')});};
    await authenticatePage(page,url);await page.goto(url);
    await page.locator('#daily-timeline .daily-row').filter({hasText:'bob'}).waitFor();
    const status = version=>page.request.get(url+'/api/state?config=0',{headers:{'X-State-Version':version}});
    const full = await status('initial');
    assert.ok((await full.json()).run);
    const version = full.headers()['x-state-version'];
    assert.ok(version);
    assert.deepEqual(await (await status(version)).json(),{unchanged:true});
    await page.click('#theme-choice');await shot('overview-dark');
    await page.click('#web-security');await page.locator('.security-entry').first().waitFor();await page.keyboard.press('Escape');
    await page.click('[data-view="accounts"]');await page.fill('#account-search','bob');
    assert.equal(await page.locator('.account-tile:visible').count(),1);
    await page.fill('#account-search','');await page.click('[data-open-account="1"][data-section="settings"]');
    await page.fill('#account-editor [data-field="name"]','unsaved name');
    await page.click('[data-view="features"]');await page.click('#open-checkin');await page.selectOption('#checkin-account-choice','0');
    await page.click('[data-checkin-section="checkins"]');
    await page.locator('.checkin-rule [data-rule-toggle]').first().click();await page.locator('.checkin-rule [data-rule-copy]').first().click();
    assert.equal(await page.locator('.checkin-rule').count(),3);
    await page.click('[data-bulk-rules]');await page.check('#rules-all');await page.click('[data-bulk-enabled="true"]');
    await page.waitForFunction(()=>!savingConfig);
    const saved=()=>JSON.parse(fs.readFileSync(file,'utf8')).telegram.users;
    assert.deepEqual(saved()[0].checkin_schedules.map(r=>r.enabled),[true,true]);
    assert.deepEqual(saved()[1],users[1]);
    assert.equal(await page.locator('.checkin-rule').count(),3,'draft survives batch');
    await page.click('#checkin-plugin-editor .save-btn');await page.waitForFunction(()=>!savingConfig);
    assert.equal(saved()[1].name,'bob','other account edits not submitted');
    assert.equal(saved()[0].checkin_schedules.length,3);assert.equal(saved()[0].checkin_schedules[2].enabled,false);
    await page.click('[data-checkin-section="bots"]');
    await page.fill('[data-bot-index="0"] [data-field="name"]','@edited_bot');
    await page.click('[data-add-bot]');
    await page.fill('[data-bot-index="1"] [data-field="name"]','@draft_bot');
    const removeBot=async()=>{
      await page.locator('[data-delete="bot"]').first().click();
      const dialog=page.locator('.ui-confirm-dialog[open]');
      assert.match(await dialog.innerText(),/offline_bot/);
      await dialog.getByRole('button',{name:'确认删除'}).click();
      await page.waitForFunction(()=>!savingConfig);
    };
    await page.route('**/api/config',route=>route.request().method()==='DELETE' ?
      route.fulfill({status:409,json:{error:'版本冲突'}}) : route.continue());
    await removeBot();
    await page.locator('#toast').filter({hasText:'版本冲突'}).waitFor();
    assert.equal(await page.locator('[data-delete="bot"]').count(),2);
    assert.ok(saved()[0].checkin_schedules[0].enabled);
    await page.unroute('**/api/config');
    await removeBot();
    assert.deepEqual(saved()[0].bot_groups.button,[]);
    assert.ok(saved()[0].checkin_schedules.every(rule=>!rule.enabled));
    assert.equal(saved()[1].name,'bob');
    assert.equal(await page.locator('[data-bot-index] [data-field="name"]').inputValue(),'@draft_bot');
    await page.click('[data-view="accounts"]');await page.locator('.account-tile').filter({hasText:'unsaved name'}).waitFor();await shot('accounts-dark');
    await page.click('#nav-admin-global-settings');await page.locator('#storage-usage strong').first().waitFor();
    await page.click('[data-storage="backup"]');await page.locator('#backup-list a').first().waitFor();
    await page.locator('#storage-panel').scrollIntoViewIfNeeded();await shot('storage-dark');
    for(const width of [390,320]){
      await page.setViewportSize({width,height:860});await page.waitForTimeout(100);
      assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(el=>el.offsetWidth && el.getBoundingClientRect().right>innerWidth+1).map(el=>[el.tagName,el.id,el.className]).slice(-5)),[]);
    }
    assert.deepEqual(errors,[]);console.log('Workspace browser PASS: timeline, security, search, rule copy/batch, draft isolation, backup, mobile layout');
  }finally{
    await browser?.close();
    if(server && server.exitCode===null){const done=new Promise(r=>server.once('close',r));server.kill();await done;}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
