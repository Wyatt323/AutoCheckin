// Dashboard, local preferences and administration. No Telegram connections.
(() => {
  const media=matchMedia('(prefers-color-scheme: dark)');
  const themes={system:'跟随系统',light:'浅色模式',dark:'深色模式'};
  let theme='system';
  try {const saved=localStorage.getItem('appearance');if(Object.hasOwn(themes,saved))theme=saved;}catch{}
  function appearance() {
    document.documentElement.dataset.dark=String(theme==='dark' || theme==='system' && media.matches);
    $('#theme-choice').textContent=themes[theme];
  }
  media.addEventListener('change',appearance);appearance();
  $('#theme-choice').onclick=()=>{
    theme=({system:'dark',dark:'light',light:'system'})[theme];
    try {localStorage.setItem('appearance',theme);}catch{}
    appearance();
  };

  let timeline=null, loading=false, lastFetch=0;
  function filterAccounts() {
    const search=$('#account-search').value.trim().toLowerCase(),state=$('#account-status').value;
    let matches=0;
    for (const tile of $$('#account-list [data-account-index]')) {
      const user=config.users[Number(tile.dataset.accountIndex)];
      if(!user)continue;
      const text=[user.name,user.session,user.profile?.username,user.profile?.userId].filter(Boolean).join(' ').toLowerCase();
      tile.hidden=!text.includes(search) || Boolean(state && state!==(user.sessionStatus || (user.sessionReady?'verified':'login_required')));
      if(!tile.hidden)matches++;
      const success=timeline?.lastSuccess?.[user.session];
      const label=tile.querySelector('.account-sort-bar small');
      if(label && success) label.textContent=`上次签到成功 · ${formatDate(success)}`;
    }
    $('#account-matches').textContent=`${matches} / ${config?.users.length || 0} 个账号`;
  }
  $('#account-search').oninput=filterAccounts;
  $('#account-status').onchange=filterAccounts;
  function renderTimeline() {
    if (!committedConfig) return;
    const now=new Date(Date.now()+28800000).toISOString(),today=now.slice(0,10);
    const items=[],results=new Map();
    if(timeline?.today===today) for(const result of timeline.results) results.set(JSON.stringify([result.category,result.account,result.ruleId]),result);
    const add=(category,user,rule,label)=>{
      if(rule.enabled===false || rule.repeat==='once' && !rule.time?.startsWith(today))return;
      const planned=category==='message' ? automationState?.planned : checkinSchedulerState?.planned;
      const assigned=planned?.find(p=>p.date===today && p.account===user.session && p.ruleId===rule.id);
      const time=rule.timeMode==='random' ? assigned?.time : rule.repeat==='once' ? rule.time.slice(11) : rule.time;
      const completed=results.get(JSON.stringify([category,user.session,rule.id]));
      const state=completed ? statusText[completed.state] || completed.state : !time ? '等待排期' : time.padEnd(8,':00')>now.slice(11,19) ? '待执行' : '暂无结果';
      items.push({time:time || `${rule.rangeStart} – ${rule.rangeEnd}`,label,account:user.name,state});
    };
    for(const user of committedConfig.users) {
      (user.checkinSchedules || []).forEach((rule,i)=>add('checkin',user,rule,`账号签到 ${i+1}`));
      if(!user.dialogFolder) for(const bot of user.bots || []) if(bot.schedule?.enabled) add('checkin',user,{...bot.schedule,id:`bot:${bot.name.toLowerCase()}`},`独立签到 · ${bot.note || bot.name}`);
      for(const rule of committedConfig.automations.schedules || []) if(rule.account===user.session)add('message',user,rule,`定时消息 · ${rule.name || rule.target}`);
    }
    items.sort((a,b)=>a.time.localeCompare(b.time));
    $('#daily-count').textContent=`${items.length} 项`;
    $('#daily-timeline').innerHTML=items.map(item=>`<div class="daily-row"><time>${escapeHtml(item.time)}</time><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.account)}</span><b class="status-badge ${item.state==='已完成'?'status-success':item.state==='运行失败'?'status-danger':'status-neutral'}">${escapeHtml(item.state)}</b></div>`).join('') || '<p>今天还没有已启用的签到或定时消息。</p>';
  }
  window.refreshDashboard=async (force=false, tickOnly=false)=>{
    if(!config || document.hidden || !['accounts','overview'].includes(currentView))return;
    if(!tickOnly){filterAccounts();if(currentView==='overview')renderTimeline();}
    if(loading || !force && Date.now()-lastFetch<30000)return;
    loading=true;lastFetch=Date.now();
    try {timeline=await api('/api/timeline');renderTimeline();filterAccounts();}catch { $('#daily-count').textContent='状态获取失败'; }
    finally{loading=false;}
  };
  refreshDashboard();

  const security=document.createElement('dialog');security.className='service-edit-dialog';
  security.innerHTML=`<div class="panel-head"><h2>登录安全</h2><button class="outline-btn" type="button">关闭</button></div><p id="session-summary"></p><button class="outline-btn" id="revoke-sessions" type="button">退出其他网页登录</button><h3>最近 20 次网页登录</h3><div id="session-history" class="bounded-list"></div>`;
  document.body.append(security);
  security.querySelector('button').onclick=()=>security.close();
  async function sessions(revoke) {
    try {
      const data=await api('/api/auth/sessions',{method:revoke?'DELETE':'GET'});
      $('#session-summary').textContent=`当前有 ${data.sessions.length} 个网页登录会话`+(data.mfa===undefined?'':` · 管理员动态验证${data.mfa?'已开启':'未开启'}`);
      $('#revoke-sessions').disabled=data.sessions.length<=1;
      $('#session-history').innerHTML=data.history.map(e=>`<div class="security-entry"><strong>${escapeHtml(formatDate(e.at))} · ${e.success?'成功':'失败'}</strong><small>${escapeHtml(e.peer)} · ${escapeHtml(e.device || '未知设备')}</small></div>`).join('');
      if(!security.open)security.showModal();
    }catch(error){toast(error.message,true);}
  }
  $('#web-security').onclick=()=>sessions(false);
  $('#revoke-sessions').onclick=()=>sessions(true);
  $('#random-password').onclick=()=>{const field=$('#web-initial-password');field.value=Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');field.select();};

  const size=bytes=>bytes>=1048576 ? `${(bytes/1048576).toFixed(1)} MB` : `${Math.ceil(bytes/1024)} KB`;
  let storageBusy=false;
  async function storage(action) {
    if(storageBusy || currentView!=='admin-global-settings' || webUser?.role!=='admin')return;
    if(action==='clean' && !await UIControls.confirm({title:'清理过期报告',message:'按已保存的保留天数，删除已结束群清理任务的过期报告和对应任务快照。待恢复权限的任务将保留。',confirmText:'清理报告'}))return;
    storageBusy=true;
    const panel=$('#storage-panel');panel.hidden=false;panel.inert=true;
    $('#storage-status').textContent='正在读取存储信息…';
    try {
      const input={action,daily:$('#backup-daily').checked,keep:Number($('#backup-keep').value),days:Number($('#report-days').value),cleanup:$('#report-clean').checked};
      const data=await api('/api/admin/storage',action==='inspect'?{}:{method:'POST',body:JSON.stringify(input)});
      const {usage,files,policy}=data;
      const labels={sessions:'Session',reports:'群清理报告',other:'其他数据文件',postgres:'数据库表',backups:'加密备份'};
      usage.backups=files.reduce((sum,f)=>sum+f.bytes,0);
      $('#storage-usage').innerHTML=Object.entries(labels).map(([field,label])=>`<div><small>${label}</small><strong>${size(usage[field])}</strong></div>`).join('');
      $('#backup-keep').value=policy.keep;$('#report-days').value=policy.days;
      $('#backup-daily').checked=policy.daily;$('#report-clean').checked=policy.cleanup;
      $('#backup-daily').disabled=!data.enabled && !policy.daily;
      $('[data-storage="backup"]').disabled=!data.enabled;
      $('[data-storage="clean"]').disabled=!usage.eligible || usage.removed;
      $('#storage-status').textContent=[data.lastError,!data.enabled && '在部署环境中设置 BACKUP_KEY 并重启后可启用备份。',`${usage.removed?'已清理':'可清理'} ${usage.eligible} 份过期报告。恢复请使用 README 中的离线命令。`].filter(Boolean).join(' ');
      $('#backup-list').innerHTML=files.map(f=>`<div class="backup-row"><span>${escapeHtml(formatDate(f.time))} · ${size(f.bytes)}</span><a class="text-link" href="/api/admin/storage?download=${encodeURIComponent(f.name)}" download>下载备份</a></div>`).join('');
      if(action!=='inspect')toast('存储操作完成');
    }catch(error){$('#storage-status').textContent=error.message;}
    finally{storageBusy=false;panel.inert=false;}
  }
  window.showStorage=()=>{
    $('#storage-panel').hidden=currentView!=='admin-global-settings' || webUser?.role!=='admin';
    if(!$('#storage-panel').hidden)storage('inspect');
  };
  $('#storage-form').onsubmit=event=>{event.preventDefault();storage('settings');};
  for(const button of $$('[data-storage]'))button.onclick=()=>storage(button.dataset.storage);
})();

(() => {
  const dialog=document.createElement('dialog');dialog.className='service-edit-dialog';
  dialog.innerHTML=`<div class="panel-head"><h2>批量管理规则</h2><button class="outline-btn" type="button" data-dismiss>关闭</button></div><p>仅更改已保存规则的启用状态，保留编辑中的其他内容。</p><label><input type="checkbox" id="rules-all"> 全选</label><div id="bulk-list" class="bounded-list"></div><div class="bottom-save"><button class="outline-btn" type="button" data-bulk-enabled="false">停用所选</button><button class="primary-btn" type="button" data-bulk-enabled="true">启用所选</button></div>`;
  document.body.append(dialog);
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  $('#rules-all').onchange=event=>{for(const box of $$('#bulk-list input'))box.checked=event.target.checked;};
  document.addEventListener('click',event=>{
    const copy=event.target.closest('[data-rule-copy]'),manage=event.target.closest('[data-bulk-rules]');
    if ((!copy && !manage) || savingConfig)return;
    readEditors();
    if(copy) {
      const context=ruleContext(copy.closest('[data-rule-key]'));
      if(!context || context.kind==='packet')return;
      const rule=structuredClone(context.rule);rule.id=crypto.randomUUID();
      if(context.kind!=='cleanup')rule.enabled=false;
      if(rule.name)rule.name=rule.name.slice(0,70)+' · 副本';
      context.list.push(rule);
      RuleCards.open(context.key.slice(0,-context.id.length)+rule.id);
      renderConfig();toast('已复制为草稿，请检查后保存');return;
    }
    const cards=[...manage.closest('.rule-list-tools').parentElement.children].filter(card=>savedRuleSettings.has(card.dataset.ruleKey));
    if(!cards.length){toast('请先保存规则');return;}
    $('#rules-all').checked=false;
    $('#bulk-list').innerHTML=cards.map(card=>`<label class="bulk-entry"><input type="checkbox" value="${escapeHtml(card.dataset.ruleKey)}"><span>${escapeHtml(card.querySelector('[data-rule-title]').textContent)}<small>${escapeHtml(card.querySelector('[data-rule-summary]').textContent)}</small></span><b>${savedRuleEnabled(card.dataset.ruleKey)?'启用':'停用'}</b></label>`).join('');
    dialog.showModal();
  });
  for(const button of dialog.querySelectorAll('[data-bulk-enabled]'))button.onclick=async()=>{
    if(savingConfig)return;
    const keys=new Set($$('#bulk-list input:checked').map(box=>box.value));
    const selected=allRuleContexts().filter(item=>keys.has(item.key));
    if(!selected.length){toast('请选择规则',true);return;}
    const first=selected[0],enabled=button.dataset.bulkEnabled==='true';
    const account=first.account || (first.kind==='message' ? first.rule.account : undefined);
    savingConfig=true;dialog.inert=true;renderRun();
    try {
      const data=await api('/api/rules',{method:'PATCH',body:JSON.stringify({kind:first.kind,account,id:first.id,ids:selected.map(item=>item.id),enabled})});
      for(const context of selected) {
        const saved=data.rule.find(r=>r.id===context.id);
        context.rule.enabled=saved.enabled;rememberSavedRule(context,saved);
      }
      automationState=data.automation;checkinSchedulerState=data.checkinScheduler;
      dialog.close();renderConfig();renderAutomationState();toast(`已${enabled?'启用':'停用'} ${selected.length} 条规则`);
    }catch(error){toast(error.message,true);}
    finally{savingConfig=false;dialog.inert=false;renderRun();}
  };
  window.addEventListener('beforeunload',event=>{
    if(!config || !committedConfig || document.body.style.visibility==='hidden')return;
    readEditors();
    const fields=u=>[u.name,u.session,u.apiId || '',u.apiHash || '',!!u.clearApiHash,u.proxyId || '',u.useGlobalCredentials===true,u.dialogFolder || '',u.checkinRetry?.mode || 'limited',u.checkinRetry?.count ?? 0,u.checkinRetry?.interval ?? 30,u.bots.map(b=>[b.name,b.note || '',b.mode,b.command || '/sign',b.schedule?.enabled ? b.schedule.time?.padEnd(8,':00') : null])];
    if (JSON.stringify(config.users.map(fields))!==JSON.stringify(committedConfig.users.map(fields)) ||
        (config.systemProviderId || '')!==(committedConfig.systemProviderId || '') ||
        allRuleContexts().some(item=>savedRuleSettings.get(item.key)!==ruleSignature(item.rule))) {
      event.preventDefault();event.returnValue=true;
    }
  });
})();
