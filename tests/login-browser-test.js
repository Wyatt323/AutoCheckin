const { authenticatePage } = require('./auth-support');
// Optional real-browser offline integration: PLAYWRIGHT_MODULE=/path/to/playwright.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), net=require('node:net');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
(async()=>{
  if (!process.env.PLAYWRIGHT_MODULE) {console.log('Browser integration skipped: set PLAYWRIGHT_MODULE to run'); return;}
  const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'login-browser-'));
  let server,browser;
  try {
    for(const file of ['database.js', 'account_profiles.js','server.js','admin_auth.js','user_auth.js','system_settings.js','outgoing_proxy.js','telegram_notifications.js','health_monitor.js','checkin_results.js','automation.js','login.js','schedule_time.js', 'run_history.js', 'checkin_scheduler.js','telegram_credentials.js']) fs.copyFileSync(path.join(__dirname,'..',file),path.join(root,file));
    fs.cpSync(path.join(__dirname,'../public'),path.join(root,'public'),{recursive:true});
    fs.copyFileSync(path.join(__dirname,'fixtures/login_worker.py'),path.join(root,'login_worker.py'));
    fs.writeFileSync(path.join(root,'config.json'),JSON.stringify({telegram:{api_id:123,api_hash:'global-offline-hash',users:['offline','cancel'].map(session=>({name:session,session,...(session==='cancel'?{api_id:123,api_hash:'offline-hash'}:{}),bots:[]}))},ai:{providers:[]},automations:{schedules:[],forwards:[]}}));
    const sock=net.createServer(); await new Promise(r=>sock.listen(0,'127.0.0.1',r)); const port=sock.address().port; await new Promise(r=>sock.close(r));
    const base=`http://127.0.0.1:${port}`;
    const env={...process.env,PORT:String(port),AUTOCHECKIN_DATA_DIR:root,PYTHON_BIN:process.env.PYTHON_BIN || path.join(__dirname,'../.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')};
    for(const key of ['DATABASE_URL','PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD'])delete env[key];
    server=spawn(process.execPath,[path.join(root,'server.js')],{env,stdio:'ignore'});
    for(let i=0;i<50;i++){try {if((await fetch(base+'/api/state')).ok) break;}catch{} await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
    const page=await browser.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    page.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
    await authenticatePage(page, base); await page.goto(base+'/#accounts'); await page.locator('[data-login-account="0"]').click();
    await page.locator('#login-qr:not([hidden])').waitFor();
    await page.waitForFunction(()=>document.querySelector('#login-qr').naturalWidth>0);
    let status=await (await fetch(base+'/api/login/status')).json(); assert.equal(status.login.active,true);
    const post=(url,data)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    assert.equal((await post('/api/run',{})).status,400);
    assert.equal((await post('/api/config',{})).status,400);
    assert.equal((await post('/api/automation/restart',{})).status,400);
    assert.equal((await fetch(base+'/api/login/status')).headers.get('cache-control'),'no-store');
    await page.reload(); await page.locator('#login-dialog[open]').waitFor();
    await page.locator('#login-password-form:not([hidden])').waitFor();
    await page.fill('#login-password','wrong'); await page.locator('#login-password-form button').click();
    await page.waitForFunction(()=>document.querySelector('#login-status').textContent.includes('密码错误'));
    await page.fill('#login-password','offline-password'); await page.locator('#login-password-form button').click();
    await page.waitForFunction(()=>document.querySelector('#login-status').textContent.includes('登录成功'));
    await page.waitForFunction(()=>!document.querySelector('#login-dialog').open);
    assert.equal(await page.locator('#login-password').inputValue(), '');
    assert.equal(await page.locator('#login-qr').getAttribute('src'), null);
    await page.waitForFunction(()=>document.querySelector('[data-account-index="0"] .account-health').textContent.includes('正常'));
    await page.locator('[data-login-account="1"]').click();await page.locator('#login-qr:not([hidden])').waitFor();
    const phoneJob=(await(await fetch(base+'/api/login/status')).json()).login.id;
    assert.equal((await post('/api/login/method',{id:'stale',method:'phone'})).status,400);
    await page.locator('[data-login-method="phone"]').click();await page.locator('#login-phone-form:not([hidden])').waitFor();
    assert.equal((await(await fetch(base+'/api/login/status')).json()).login.id,phoneJob,'method switch keeps the login worker');
    assert.equal((await post('/api/login/phone',{id:phoneJob,phone:'13812345678'})).status,400);
    const screenshot=async name=>{if(process.env.AUTOCHECKIN_TEST_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.AUTOCHECKIN_TEST_SCREENSHOT_DIR,name+'.png'),fullPage:true});};
    await screenshot('telegram-phone-login');
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:900});
      assert.ok(await page.locator('#login-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),`login fits ${width}px`);
      if(width===390)await screenshot('telegram-phone-mobile');
    }
    await page.setViewportSize({width:1280,height:900});
    await page.locator('#login-phone').fill('+86 138-1234-5678');await page.locator('#login-phone-form button').click();
    await page.locator('#login-code-form:not([hidden])').waitFor();
    assert.equal(await page.locator('#login-qr').getAttribute('src'),null);
    status=await(await fetch(base+'/api/login/status')).json();assert.ok(!JSON.stringify(status).includes('13812345678'));
    await page.reload();await page.locator('#login-code-form:not([hidden])').waitFor();
    assert.ok((await page.locator('#login-code-destination').innerText()).includes('••'));
    await screenshot('telegram-code-login');
    await page.locator('#login-code').fill('00000');await page.locator('#login-code-form button[type="submit"]').click();
    await page.waitForFunction(()=>document.querySelector('#login-status').textContent.includes('验证码错误'));
    assert.equal(await page.locator('#login-code').inputValue(),'');
    await page.locator('#login-code').fill('54321');await page.locator('#login-code-form button[type="submit"]').click();
    await page.locator('#login-password-form:not([hidden])').waitFor();
    assert.equal(await page.locator('[data-login-method="qr"]').isDisabled(),true);
    await page.locator('#login-password').fill('offline-password');await page.locator('#login-password-form button').click();
    await page.waitForFunction(()=>!document.querySelector('#login-dialog').open);
    for(const input of ['phone','code','password'])assert.equal(await page.locator('#login-'+input).inputValue(),'');
    assert.ok(!fs.readFileSync(path.join(root,'config.json'),'utf8').includes('13812345678'));
    assert.ok(!fs.readFileSync(path.join(root,'config.json'),'utf8').includes('54321'));
    await page.locator('[data-login-account="1"]').click(); await page.locator('#login-qr:not([hidden])').waitFor();
    await page.locator('#login-cancel').click();
    for(let i=0;i<40;i++){status=await(await fetch(base+'/api/login/status')).json(); if(!status.login.active)break; await new Promise(r=>setTimeout(r,100));}
    assert.equal(status.login.state,'cancelled'); assert.equal(status.login.active,false); assert.equal(status.login.png,undefined);
    await page.waitForFunction(()=>!document.querySelector('[data-login-account="1"]').disabled);
    await page.locator('[data-login-account="1"]').click(); await page.locator('#login-qr:not([hidden])').waitFor();
    await page.locator('#login-cancel').click();
    await page.waitForFunction(()=>!document.querySelector('[data-login-account="1"]').disabled);
    await page.locator('[data-open-account="1"][data-section="settings"]').first().click();
    await page.locator('[data-delete="user"]').click();
    const confirmDeletion=async()=>{
      await page.locator('.ui-confirm-dialog[open]').getByRole('button',{name:'确认删除'}).click();
      await page.locator('#account-editor .account-card').waitFor({state:'detached'});
    };
    await page.locator('.ui-confirm-dialog[open]').getByRole('button',{name:'取消'}).click();
    await page.locator('.ui-confirm-dialog[open]').waitFor({state:'hidden'});
    assert.equal(await page.locator('.account-tile').count(),2);
    await page.locator('[data-delete="user"]').click();
    await confirmDeletion();
    assert.equal((await (await fetch(base+'/api/state')).json()).config.users.length,1);
    assert.equal(await page.locator('#account-editor .account-card').count(),0, 'removed editor must not survive deletion');
    await page.evaluate(()=>readEditors());
    await page.locator('#add-account').click();
    await page.locator('[data-delete="user"]').click();
    await confirmDeletion();
    await page.locator('[data-open-account="0"][data-section="settings"]').first().click();
    await page.locator('[data-delete="user"]').click();
    await confirmDeletion();
    assert.equal((await (await fetch(base+'/api/state')).json()).config.users.length,0);
    await page.evaluate(()=>readEditors());
    assert.equal(await page.locator('.account-tile').count(),0);
    server.kill(); await new Promise(r=>server.once('close',r)); server=null;
    assert.deepEqual(errors,[]); console.log('Real Chromium offline integration PASS: QR/phone switching, code retry/reload, 2FA, session refresh, credential clearing, responsive layout, cancel, API locks');
  } finally {
    await browser?.close(); if(server){server.kill(); await new Promise(r=>server.once('close',r));} fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
