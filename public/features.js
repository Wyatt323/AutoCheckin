let featureEditorOpen = false;
let cleanupEditorOpen = false;
let checkinEditorOpen = false;
let redPacketEditorOpen = false;
let checkinAccountIndex = null;
let checkinSection = 'bots';
let cleanupRuns = [], cleanupStarting = new Set();
let savedCleanupRules = new Map();
const cleanupSignature = rule => JSON.stringify([rule.name || '',rule.account || '',rule.group || '']);
function rememberSavedCleanupSettings(source = config) {
  savedCleanupRules = new Map((source.plugins?.zeroSpeakers || []).map(rule=>[rule.id,cleanupSignature(rule)]));
}
let featureLookupTimer = null, featureLookupRunning = false;
const featureRules = () => config?.automations?.forwardPins || [];
const featureRule = id => featureRules().find(rule => rule.id === id);
const featureVisible = () => !document.hidden && currentView === 'features' && (featureEditorOpen || cleanupEditorOpen || redPacketEditorOpen);
const redPacketRules = () => config?.automations?.redPackets || [];
const redPacketRule = id => redPacketRules().find(rule => rule.id === id);
const featurePeerSelector = '[data-feature-rule] [data-feature-peer], [data-cleanup-rule] [data-feature-peer], [data-red-packet-rule] [data-feature-peer]';
const cleanupRules = () => config?.plugins?.zeroSpeakers || [];
const cleanupRule = id => cleanupRules().find(rule=>rule.id===id);
function peerRule(input) {
  const card = input.closest('[data-feature-rule],[data-cleanup-rule],[data-red-packet-rule]');
  if (card?.hasAttribute('data-red-packet-rule')) return redPacketRule(card.dataset.redPacketRule);
  return card?.hasAttribute('data-cleanup-rule') ? cleanupRule(card.dataset.cleanupRule) : featureRule(card?.dataset.featureRule);
}

function readFeatureEditors() {
  if (!config) return;
  document.querySelectorAll('[data-feature-rule]').forEach(card => {
    const rule = featureRule(card.dataset.featureRule);
    if (!rule) return;
    card.querySelectorAll('[data-feature-field]').forEach(input => { rule[input.dataset.featureField] = input.type === 'checkbox' ? input.checked : input.value; });
    rule.sources = [...card.querySelectorAll('[data-feature-source]')].map(input => input.value.trim());
    rule.keywords = [...card.querySelectorAll('[data-feature-keyword]')].map(input => input.value.trim()).filter(Boolean);
  });
  document.querySelectorAll('[data-cleanup-rule]').forEach(card=>{
    const rule=cleanupRule(card.dataset.cleanupRule);
    if(rule)card.querySelectorAll('[data-cleanup-field]').forEach(input=>{rule[input.dataset.cleanupField]=input.value.trim();});
  });
  document.querySelectorAll('[data-red-packet-rule]').forEach(card => {
    const rule = redPacketRule(card.dataset.redPacketRule);
    if (!rule) return;
    card.querySelectorAll('[data-red-packet-field]').forEach(input => {
      rule[input.dataset.redPacketField] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value.trim();
    });
    rule.groups = [...card.querySelectorAll('[data-red-packet-group]')].map(input => input.value.trim());
    card.querySelectorAll('[data-red-packet-words]').forEach(input => {rule[input.dataset.redPacketWords] = input.value.split(/\r?\n/).map(word => word.trim()).filter(Boolean);});
  });
}

function featurePeerInput(value, label, attribute) {
  return `<span class="peer-input-row"><input ${attribute} data-feature-peer value="${escapeHtml(value || '')}" aria-label="${label}" placeholder="ID、@用户名 或 t.me 链接" maxlength="120"><span class="peer-name" data-feature-peer-name hidden role="status" aria-live="polite"></span></span>`;
}

function renderFeatureCenter() {
  if (!config) return;
  config.automations.forwardPins ||= [];
  config.automations.redPackets ||= [];
  config.plugins ||= {};config.plugins.zeroSpeakers ||= [];
  const editorOpen = featureEditorOpen || cleanupEditorOpen || checkinEditorOpen || redPacketEditorOpen;
  $('#view-features').setAttribute('aria-labelledby', checkinEditorOpen ? 'checkin-plugin-title' : featureEditorOpen ? 'forward-pin-title' : cleanupEditorOpen ? 'zero-speakers-title' : redPacketEditorOpen ? 'red-packet-title' : 'feature-center-title');
  $('#feature-center-heading').hidden = editorOpen;
  $('#feature-catalog').hidden = editorOpen;
  renderCheckinCenter();
  $('#forward-pin-editor').hidden = !featureEditorOpen;
  const rules = featureRules(), enabled = rules.filter(rule => rule.enabled !== false).length;
  $('#forward-pin-count').textContent = rules.length ? `${rules.length} 条规则 · ${enabled} 条启用` : '尚无规则';
  $('#add-forward-pin').disabled = !config.users.length;
  renderCleanupCenter();
  renderRedPacketCenter();
  $('#forward-pin-rules').innerHTML = !featureEditorOpen ? '' : rules.length ? rules.map((rule, index) => `
    <article class="automation-card feature-rule" data-feature-rule="${escapeHtml(rule.id)}">
      <div class="automation-card-head"><div class="automation-card-symbol">${lineIcon('forward')}</div><div><strong>${escapeHtml(rule.name || `规则 ${index + 1}`)}</strong><small>${(rule.sources || []).length} 个监听来源 · ${rule.keywords?.length ? `${rule.keywords.length} 个关键词` : '全部新消息'}</small></div><div class="automation-card-actions"><label class="auto-switch"><input type="checkbox" data-feature-field="enabled" ${rule.enabled !== false ? 'checked' : ''}><i></i>启用规则</label><button class="delete-btn" type="button" data-feature-remove>删除规则</button></div></div>
      <div class="auto-field-grid">
        <label class="auto-field"><span>规则名称</span><input data-feature-field="name" value="${escapeHtml(rule.name || '')}" maxlength="80" placeholder="例如 重要通知同步"></label>
        <label class="auto-field"><span>执行 TG 账号</span><select data-feature-field="account" aria-label="执行 TG 账号"><option value="">选择账号</option>${config.users.map(user => `<option value="${escapeHtml(user.session)}" ${user.session === rule.account ? 'selected' : ''}>${escapeHtml(user.name)} (${escapeHtml(user.session)})${user.sessionReady ? '' : ' · 待登录'}</option>`).join('')}</select></label>
        <div class="auto-field wide"><div class="feature-field-heading"><span>监听来源</span><button class="outline-btn" type="button" data-feature-add-source>＋ 添加来源</button></div><div class="feature-input-list">${(rule.sources || ['']).map((source, i) => `<div class="feature-input-item">${featurePeerInput(source, `监听来源 ${i + 1}`, 'data-feature-source')}<button class="feature-remove-item" type="button" data-feature-remove-source="${i}" aria-label="移除来源 ${i + 1}">×</button></div>`).join('')}</div><small>每条规则支持 1–20 个群组或频道；多个来源使用同一执行账号。</small></div>
        <label class="auto-field wide"><span>转发目标</span>${featurePeerInput(rule.target, '转发目标', 'data-feature-field="target"')}</label>
        <div class="auto-field wide"><div class="feature-field-heading"><span>关键词 · 可选</span><button class="outline-btn" type="button" data-feature-add-keyword>＋ 添加关键词</button></div><div class="feature-input-list feature-keywords">${(rule.keywords || []).map((keyword, i) => `<div class="feature-input-item"><input data-feature-keyword value="${escapeHtml(keyword)}" aria-label="关键词 ${i + 1}" maxlength="100" placeholder="填写要匹配的文字"><button class="feature-remove-item" type="button" data-feature-remove-keyword="${i}" aria-label="移除关键词 ${i + 1}">×</button></div>`).join('') || '<p class="feature-all-messages">未添加关键词 · 转发全部新消息</p>'}</div><small>命中任意关键词即可转发，最多 50 个；按文字包含匹配，不使用正则表达式。</small></div>
        <label class="auto-switch feature-pin-switch"><input type="checkbox" data-feature-field="pinAfterForward" ${rule.pinAfterForward ? 'checked' : ''}><i></i><span>转发后置顶<small>置顶转发到目标的消息，不发送置顶通知。</small></span></label>
      </div>
    </article>`).join('') : `<div class="automation-empty">${config.users.length ? '还没有规则。点击“添加规则”配置你的监听来源。' : '请先在账号管理中添加并登录 Telegram 账号，再配置插件。'}</div>`;
  renderFeatureStatus();
  refreshRuleCards();
  scheduleFeatureLookup();
  syncCheckinRoute();
}

function syncCheckinRoute() {
  if (currentView !== 'features') return;
  const query = new URLSearchParams({plugin:'checkin',section:checkinSection});
  const account = config.users[checkinAccountIndex]?.session;
  if (account) query.set('account',account);
  history.replaceState(null,'',checkinEditorOpen ? `#features?${query}` : '#features');
}

function openCheckinFeature(index = null, section = 'bots') {
  if (!config) return;
  readEditors();
  if (index !== null && config.users[index]) checkinAccountIndex = index;
  checkinSection = section === 'checkins' ? 'checkins' : 'bots';
  checkinEditorOpen = true;
  featureEditorOpen = cleanupEditorOpen = redPacketEditorOpen = false;
  navigate('features');
  window.scrollTo({top:0,behavior:'smooth'});
}

function showCheckinSection(section) {
  checkinSection = section === 'checkins' ? 'checkins' : 'bots';
  $$('#checkin-plugin-tabs [data-checkin-section]').forEach(button => {
    const active = button.dataset.checkinSection === checkinSection;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  });
  $$('#checkin-config-editor [data-checkin-pane]').forEach(pane => {pane.hidden = pane.dataset.checkinPane !== checkinSection;});
  syncCheckinRoute();
}

function renderCheckinRetry(user) {
  const retry = user.checkinRetry || {mode:'limited',count:0,interval:30};
  return `<section class="bot-source-settings checkin-retry-settings"><div><h3>失败重试</h3><p>一轮结束后只重试未成功的 Bot，成功和无需签到的 Bot 不重复执行。适用于手动签到、账号定时与 Bot 独立定时。</p></div><div class="checkin-retry-fields"><label class="field"><span>重试方式</span><select data-checkin-retry="mode" aria-label="签到失败重试方式"><option value="limited" ${retry.mode === 'until_success' ? '' : 'selected'}>指定重试次数</option><option value="until_success" ${retry.mode === 'until_success' ? 'selected' : ''}>持续重试直到成功</option></select></label><label class="field" data-retry-count-field ${retry.mode === 'until_success' ? 'hidden' : ''}><span>追加重试次数</span><input type="number" min="0" max="100" step="1" data-checkin-retry="count" value="${escapeHtml(retry.count)}" aria-label="签到追加重试次数"><small>0 表示不追加重试，最多 100 次；每轮保留原有验证重试。</small></label><label class="field"><span>重试间隔 · 秒</span><input type="number" min="5" max="3600" step="1" data-checkin-retry="interval" value="${escapeHtml(retry.interval)}" aria-label="签到重试间隔"><small>5–3600 秒，Telegram 要求等待更久时会顺延。</small></label></div><p data-retry-unlimited-note ${retry.mode === 'until_success' ? '' : 'hidden'}>持续重试可能长时间运行，可在当前签到弹窗停止任务；重启服务后不会自动恢复本次重试。</p></section>`;
}

function renderCheckinCenter() {
  const configured = config.users.filter(user => user.bots.length || (user.botSource ? user.botSource === 'folder' : Boolean(user.dialogFolder)));
  const botCount = config.users.reduce((sum,user) => sum + user.bots.length,0);
  $('#checkin-plugin-count').textContent = config.users.length ? `${configured.length} 个账号已配置 · ${botCount} 个 Bot` : '尚无账号';
  $('#checkin-plugin-editor').hidden = !checkinEditorOpen;
  if (!checkinEditorOpen) {$('#checkin-config-editor').replaceChildren();return;}
  if (checkinAccountIndex === null || !config.users[checkinAccountIndex]) checkinAccountIndex = config.users.length ? 0 : null;
  const user = config.users[checkinAccountIndex];
  $('#checkin-workspace').hidden = !user;
  $('#checkin-no-accounts').hidden = Boolean(user);
  $('#checkin-config-editor').replaceChildren();
  $('#checkin-account-choice').innerHTML = config.users.map((user,index) => `<option value="${index}">${escapeHtml(user.name || user.session || '未命名账号')} (${escapeHtml(user.session || '待设置 Session')})${user.sessionReady ? '' : ' · 待登录'}</option>`).join('');
  if (user) {
    $('#checkin-account-choice').value = String(checkinAccountIndex);
    $('#checkin-account-avatar').innerHTML = accountAvatar(user);
    $('#checkin-account-summary').textContent = `${({unverified:'Session 待验证',offline:'Telegram 连接离线',login_required:'尚未登录，请先到账号管理登录'})[user.sessionStatus] || (user.sessionReady ? '已登录 Telegram' : '尚未登录，请先到账号管理登录')} · ${user.bots.length} 个 Bot · ${(user.checkinSchedules || []).length} 个账号签到计划`;
    $('#checkin-account-status').dataset.checkinStatus = checkinAccountIndex;
    $('#checkin-config-editor').innerHTML = `<div class="account-card checkin-account-card" data-checkin-account="${checkinAccountIndex}"><section data-checkin-pane="bots">${renderCheckinRetry(user)}${renderAccountBots(user,checkinAccountIndex)}</section><section data-checkin-pane="checkins">${renderCheckinSchedules(user,checkinAccountIndex)}</section></div>`;
    showCheckinSection(checkinSection);
  }
  renderCheckinStatus();
  renderRun();
  refreshRuleCards();
}

function readCheckinEditors() {
  $$('#checkin-config-editor [data-checkin-account]').forEach(card => {
    const user = config.users[Number(card.dataset.checkinAccount)];
    if (!user) return;
    user.botSource = card.querySelector('[data-bot-source]').value;
    user.dialogFolder = card.querySelector('[data-dialog-folder]').value;
    user.checkinRetry = Object.fromEntries([...card.querySelectorAll('[data-checkin-retry]')].map(input => [input.dataset.checkinRetry,input.type === 'number' ? Number(input.value) : input.value]));
    card.querySelectorAll('tr[data-bot-index]').forEach(row => {
      const bot = user.bots[Number(row.dataset.botIndex)];
      if (!bot) return;
      row.querySelectorAll('[data-field]').forEach(input => {bot[input.dataset.field] = input.value;});
      bot.schedule = {enabled:row.querySelector('[data-bot-schedule-enabled]').checked,time:row.querySelector('[data-bot-schedule-time]').value};
    });
    card.querySelectorAll('[data-checkin-index]').forEach(row => {
      const schedule = user.checkinSchedules[Number(row.dataset.checkinIndex)];
      if (schedule) row.querySelectorAll('[data-field]').forEach(input => {schedule[input.dataset.field] = input.type === 'checkbox' ? input.checked : input.value;});
    });
  });
}

$('#close-checkin').addEventListener('click',() => {readEditors();closeModeMenu();window.UIControls?.close();checkinEditorOpen=false;renderFeatureCenter();});
$('#checkin-account-choice').addEventListener('change',event => {readEditors();closeModeMenu();checkinAccountIndex=Number(event.target.value);renderCheckinCenter();});
$('#checkin-plugin-tabs').addEventListener('click',event => {
  const button = event.target.closest('[data-checkin-section]');
  if (button) {readEditors();closeModeMenu();window.UIControls?.close();showCheckinSection(button.dataset.checkinSection);}
});
$('#checkin-run').addEventListener('click',() => {const user=config.users[checkinAccountIndex];if(user)startRun(user.session);});
$('#checkin-run-all').addEventListener('click',() => startRun());
$('#checkin-account-logs').addEventListener('click',() => {const user=config.users[checkinAccountIndex];if(user)openAccountLogs(user.session);});
$('#checkin-account-settings').addEventListener('click',() => openAccount(checkinAccountIndex));

function renderFeatureStatus() {
  const element = $('#feature-runtime-status');
  if (!element) return;
  const names = {idle:'未启动',starting:'准备监听',running:'运行中',paused:'已暂停',stopping:'正在停止',failed:'运行异常',unavailable:'无法启动'};
  const text = `自动化：${names[automationState?.status] || '读取中'}${automationState?.message ? ' · '+automationState.message : ''}`;
  element.textContent = text;
  $('#red-packet-runtime-status').textContent = text;
  renderRedPacketStatus();
}

function paintFeaturePeerNames() {
  $$(featurePeerSelector).forEach(input => {
    const rule = peerRule(input), value = input.value.trim();
    const badge = input.parentElement.querySelector('[data-feature-peer-name]');
    const entry = peerNames.get(peerKey(rule?.account, value));
    const user = config.users.find(user => user.session === rule?.account);
    const waiting = !rule?.account ? '请先选择执行账号' : !user?.sessionReady ? '请先登录此账号' : runBusy(rule.account) ? '任务结束后自动查询' : '等待查询…';
    badge.hidden = !value;
    badge.className = `peer-name ${entry?.status === 'ok' ? 'resolved' : entry?.status === 'error' ? 'unavailable' : 'loading'}`;
    badge.textContent = entry?.status === 'ok' ? entry.title : entry?.message || waiting;
    badge.title = entry?.status === 'ok' ? `${entry.title} · ID ${entry.id}` : entry?.message || waiting;
  });
  refreshRuleCards();
}

function scheduleFeatureLookup(delay = 250) {
  clearTimeout(featureLookupTimer);
  if (!featureVisible()) return;
  paintFeaturePeerNames();
  featureLookupTimer = setTimeout(resolveFeaturePeers, delay);
}

async function resolveFeaturePeers() {
  if (featureLookupRunning || !featureVisible()) return;
  let account;
  let blockedByTask = false;
  const peers = [];
  for (const input of $$(featurePeerSelector)) {
    if (input.closest('[hidden],[inert]')) continue;
    const rule = peerRule(input), value = input.value.trim();
    if (!value || !rule?.account || !config.users.some(user => user.session === rule.account && user.sessionReady)) continue;
    if (runBusy(rule.account)) {blockedByTask=true;continue;}
    const cached = peerNames.get(peerKey(rule.account, value));
    if (cached?.expires > Date.now()) continue;
    account ||= rule.account;
    if (rule.account === account && !peers.includes(value)) peers.push(value);
    if (peers.length === 4) break;
  }
  if (!peers.length) {
    if(blockedByTask)featureLookupTimer=setTimeout(resolveFeaturePeers,2000);
    return;
  }
  featureLookupRunning = true;
  for (const value of peers) peerNames.set(peerKey(account,value),{status:'loading',message:'查询中…',expires:0});
  paintFeaturePeerNames();
  try {
    const data = await api('/api/accounts/chats/resolve',{method:'POST',body:JSON.stringify({account,peers})});
    for (const value of peers) {
      const result = data.results?.find(item => item.value === value);
      peerNames.set(peerKey(account,value),{...(result || {status:'error',message:'暂时无法获取名称'}),expires:Date.now()+(result?.status === 'ok' ? 600000 : 30000)});
    }
  } catch (error) {
    for (const value of peers) peerNames.set(peerKey(account,value),{status:'error',message:error.message,expires:Date.now()+10000});
  } finally {
    featureLookupRunning = false;
    while (peerNames.size > 400) peerNames.delete(peerNames.keys().next().value);
    scheduleFeatureLookup();
  }
}

$('#open-forward-pin').addEventListener('click',() => {readEditors();checkinEditorOpen=redPacketEditorOpen=false;featureEditorOpen=true;cleanupEditorOpen=false;renderFeatureCenter();});
$('#close-forward-pin').addEventListener('click',() => {readEditors();featureEditorOpen=false;renderFeatureCenter();});
$('#add-forward-pin').addEventListener('click',() => {
  readEditors();
  if (!config.users.length) {toast('先添加 Telegram 账号',true);return;}
  const rule = {id:crypto.randomUUID(),enabled:true,name:'',account:(config.users.find(user => user.sessionReady) || config.users[0]).session,sources:[''],target:'',keywords:[],pinAfterForward:false};
  config.automations.forwardPins.push(rule);RuleCards.open(`forward:${rule.id}`);
  renderFeatureCenter();$('#forward-pin-rules [data-feature-rule]:last-child [data-feature-field="name"]')?.focus();
});
$('#forward-pin-rules').addEventListener('click',async event => {
  const card = event.target.closest('[data-feature-rule]');
  if (!card) return;
  // Preserve empty keyword slots before reading the other editors.
  const keywords = [...card.querySelectorAll('[data-feature-keyword]')].map(input => input.value.trim());
  readEditors();
  const rule = featureRule(card.dataset.featureRule);
  if (!rule) return;
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-feature-remove')) {
    await deleteRuleConfig(card);return;
  } else if (button.hasAttribute('data-feature-add-source')) {
    if (rule.sources.length >= 20) {toast('每条规则最多 20 个来源',true);return;} rule.sources.push('');
  } else if (button.hasAttribute('data-feature-remove-source')) {
    rule.sources.splice(Number(button.dataset.featureRemoveSource),1);if (!rule.sources.length) rule.sources.push('');
  } else if (button.hasAttribute('data-feature-add-keyword')) {
    if (keywords.length >= 50) {toast('每条规则最多 50 个关键词',true);return;} rule.keywords=[...keywords,''];
  } else if (button.hasAttribute('data-feature-remove-keyword')) {
    keywords.splice(Number(button.dataset.featureRemoveKeyword),1);rule.keywords=keywords;
  } else return;
  renderFeatureCenter();
});
function onFeaturePeerInput(event) {
  if (event.target.matches('[data-feature-peer]')) scheduleFeatureLookup(event.type === 'input' ? 250 : 0);
}
$('#forward-pin-rules').addEventListener('input',onFeaturePeerInput);
$('#forward-pin-rules').addEventListener('paste',onFeaturePeerInput);
$('#forward-pin-rules').addEventListener('focusout',onFeaturePeerInput);
$('#forward-pin-rules').addEventListener('change',() => {readFeatureEditors();scheduleFeatureLookup(0);});
document.addEventListener('visibilitychange',() => scheduleFeatureLookup(0));
window.addEventListener('pagehide',() => clearTimeout(featureLookupTimer),{once:true});

function cleanupAccountSelect(rule) {
  return `<select data-cleanup-field="account" aria-label="执行 TG 账号"><option value="">选择账号</option>${config.users.map(user=>`<option value="${escapeHtml(user.session)}" ${user.session===rule.account ? 'selected' : ''}>${escapeHtml(user.name)} (${escapeHtml(user.session)})${user.sessionReady ? '' : ' · 待登录'}</option>`).join('')}</select>`;
}
function renderCleanupCenter() {
  $('#zero-speakers-editor').hidden=!cleanupEditorOpen;
  $('#zero-speakers-count').textContent=cleanupRules().length ? `${cleanupRules().length} 条规则 · 手动启动` : '尚无规则';
  $('#add-zero-speakers').disabled=!config.users.length;
  if (!cleanupEditorOpen) { $('#zero-speakers-rules').replaceChildren(); return; }
  $('#zero-speakers-rules').innerHTML=cleanupRules().map((rule,index)=>`<article class="automation-card feature-rule" data-cleanup-rule="${escapeHtml(rule.id)}"><div class="automation-card-head"><div class="automation-card-symbol">${lineIcon('account')}</div><div><strong>${escapeHtml(rule.name || `清理规则 ${index+1}`)}</strong><small>检测 → Excel 报告 → 群内确认 → 清理</small></div><div class="automation-card-actions"><button class="delete-btn" type="button" data-cleanup-remove>删除规则</button></div></div><div class="auto-field-grid"><label class="auto-field"><span>规则名称</span><input data-cleanup-field="name" value="${escapeHtml(rule.name || '')}" maxlength="80" placeholder="例如 交流群成员清理"></label><label class="auto-field"><span>执行 TG 账号</span>${cleanupAccountSelect(rule)}</label><label class="auto-field wide"><span>目标群组</span>${featurePeerInput(rule.group,'目标群组','data-cleanup-field="group"')}<small>支持普通群组和超级群组。请使用有移除成员权限的管理员账号。</small></label></div><div class="cleanup-rule-runtime" data-cleanup-runtime></div><div class="cleanup-rule-actions"><button class="primary-btn" type="button" data-cleanup-run>启动检测</button><button class="outline-btn" type="button" data-cleanup-stop hidden>停止任务</button><a class="outline-btn" data-cleanup-report hidden>下载 Excel</a></div></article>`).join('') || `<div class="automation-empty">${config.users.length ? '点击“添加规则”，选择账号与需要检测的群组。' : '请先添加并登录 Telegram 账号。'}</div>`;
  renderCleanupStatus();
}
function renderCleanupStatus(runs = cleanupRuns) {
  cleanupRuns=runs;
  const phases={preparing:'准备检测',scanning:'正在检测历史发言',reporting:'生成并发送 Excel',awaiting_confirmation:'等待执行账号在群内发送“是”或“否”',kicking:'正在清理并解除个人限制',completed:'检测/清理已完成',partial:'部分清理完成',cancelled:'已取消',failed:'运行失败'};
  $$('[data-cleanup-rule]').forEach(card=>{
    const rule=cleanupRule(card.dataset.cleanupRule), run=cleanupRuns.filter(run=>run.ruleId===rule?.id).at(-1);
    const active=run && ['running','stopping'].includes(run.state), progress=run?.featureProgress || {};
    if(card.dataset.cleanupActive==='yes' && !active)scheduleFeatureLookup();
    card.dataset.cleanupActive=active ? 'yes' : 'no';
    card.querySelectorAll('[data-cleanup-field]').forEach(input=>{input.disabled=Boolean(active);});
    const label=run ? (active ? phases[progress.phase] || '运行中' : statusText[run.state] || run.state) : '尚未运行';
    const counts=progress.total!==undefined ? `群成员 ${progress.total} 人 · 0发言 ${progress.zeroCount ?? '检测中'} 人${progress.eligibleCount!==undefined ? ' · 可清理 '+progress.eligibleCount+' 人' : ''}` : progress.scanned ? `已扫描 ${progress.scanned} 条历史消息` : '启动检测后，会先向群内发送检测提示。';
    card.querySelector('[data-cleanup-runtime]').innerHTML=`<strong>${escapeHtml(label)}</strong><small>${escapeHtml(counts)}${run ? ' · '+escapeHtml(formatDate(run.startedAt)) : ''}</small>${progress.removed ? `<small>已移出 ${Number(progress.removed)} 人 · 跳过 ${Number(progress.skipped || 0)} 人 · 失败 ${Number(progress.failed || 0)} 人</small>` : ''}`;
    card.querySelector('[data-cleanup-run]').disabled=active || cleanupStarting.has(rule?.id) || runBusy(rule?.account) || savingConfig || !config.users.some(user=>user.session===rule?.account && user.sessionReady);
    const stop=card.querySelector('[data-cleanup-stop]');stop.hidden=!active;stop.disabled=run?.state==='stopping';stop.dataset.runId=run?.id || '';
    card.querySelector('[data-cleanup-remove]').disabled=Boolean(active || savingConfig || runBusy() || (typeof loginState !== 'undefined' && loginState?.active));
    const report=card.querySelector('[data-cleanup-report]');report.hidden=!progress.reportReady;report.href=run ? '/api/features/zero-speakers/report?id='+encodeURIComponent(run.id) : '#';
  });
}
$('#open-zero-speakers').addEventListener('click',()=>{readEditors();checkinEditorOpen=redPacketEditorOpen=false;featureEditorOpen=false;cleanupEditorOpen=true;renderFeatureCenter();});
$('#close-zero-speakers').addEventListener('click',()=>{readEditors();cleanupEditorOpen=false;renderFeatureCenter();});
$('#add-zero-speakers').addEventListener('click',()=>{
  readEditors();if(!config.users.length){toast('先添加 Telegram 账号',true);return;}
  const rule = {id:crypto.randomUUID(),name:'',account:(config.users.find(user=>user.sessionReady) || config.users[0]).session,group:''};
  config.plugins.zeroSpeakers.push(rule);RuleCards.open(`cleanup:${rule.id}`);
  renderFeatureCenter();$('#zero-speakers-rules [data-cleanup-rule]:last-child input')?.focus();
});
$('#zero-speakers-rules').addEventListener('input',onFeaturePeerInput);
$('#zero-speakers-rules').addEventListener('paste',onFeaturePeerInput);
$('#zero-speakers-rules').addEventListener('focusout',onFeaturePeerInput);
$('#zero-speakers-rules').addEventListener('change',()=>{readFeatureEditors();scheduleFeatureLookup(0);renderCleanupStatus();});
$('#zero-speakers-rules').addEventListener('click',async event=>{
  const button=event.target.closest('button'),card=event.target.closest('[data-cleanup-rule]');if(!button || !card)return;
  const id=card.dataset.cleanupRule;
  try {
    if(button.hasAttribute('data-cleanup-remove')) {
      await deleteRuleConfig(card);
    }else if(button.hasAttribute('data-cleanup-run')) {
      cleanupStarting.add(id);renderCleanupStatus();
      readEditors();
      if(runBusy()) {
        if(savedCleanupRules.get(id)!==cleanupSignature(cleanupRule(id)))throw Error('当前有其他任务运行，请先等待结束并保存此规则；已保存且未修改的规则可以并行启动。');
      }else if(!await saveRuleConfig(card))return;
      const data=await api('/api/features/zero-speakers/run',{method:'POST',body:JSON.stringify({ruleId:id})});
      cleanupRuns.push(data.run);renderCleanupStatus();await poll();toast('检测已启动，请在目标群查看报告并确认');
    }else if(button.hasAttribute('data-cleanup-stop')) {
      if(!await UIControls.confirm({title:'停止清理任务',message:'确定停止本次任务？已经移出的成员不会重新加入，后续成员将停止处理。',confirmText:'停止任务'}))return;
      await api('/api/features/zero-speakers/stop',{method:'POST',body:JSON.stringify({id:button.dataset.runId})});await poll();
    }
  }catch(error){toast(error.message,true);}finally{cleanupStarting.delete(id);renderCleanupStatus();}
});
if(config)rememberSavedCleanupSettings();

function renderRedPacketCenter() {
  $('#red-packet-editor').hidden = !redPacketEditorOpen;
  const rules = redPacketRules();
  $('#red-packet-count').textContent = rules.length ? `${rules.length} 条规则 · ${rules.filter(rule => rule.enabled !== false).length} 条启用` : '尚无规则';
  $('#add-red-packet').disabled = !config.users.length;
  if (!redPacketEditorOpen) { $('#red-packet-rules').replaceChildren(); return; }
  $('#red-packet-rules').innerHTML = rules.map((rule,index) => `
    <article class="automation-card feature-rule" data-red-packet-rule="${escapeHtml(rule.id)}">
      <div class="automation-card-head"><div class="automation-card-symbol">${lineIcon('gift')}</div><div><strong>${escapeHtml(rule.name || `红包规则 ${index+1}`)}</strong><small>${rule.groups?.length || 0} 个监听群组 · /red 自动领取</small></div><div class="automation-card-actions"><label class="auto-switch"><input type="checkbox" data-red-packet-field="enabled" ${rule.enabled !== false ? 'checked' : ''}><i></i>启用规则</label><button class="delete-btn" type="button" data-red-packet-remove>删除规则</button></div></div>
      <div class="auto-field-grid packet-rule-fields">
        <label class="auto-field"><span>规则名称</span><input data-red-packet-field="name" value="${escapeHtml(rule.name || '')}" maxlength="80" placeholder="例如 牛逼群红包"></label>
        <label class="auto-field"><span>执行 TG 账号</span><select data-red-packet-field="account" aria-label="执行 TG 账号"><option value="">选择账号</option>${config.users.map(user => `<option value="${escapeHtml(user.session)}" ${user.session === rule.account ? 'selected' : ''}>${escapeHtml(user.name)} (${escapeHtml(user.session)})${user.sessionReady ? '' : ' · 待登录'}</option>`).join('')}</select></label>
        <label class="auto-field"><span>红包 Bot · 可选</span><input data-red-packet-field="botUsername" value="${escapeHtml(rule.botUsername || '')}" placeholder="例如 @niubi_bot" maxlength="120" title="填写后只领取该 Bot 的红包；留空匹配群内 Bot 的领取按钮。" aria-description="填写后只领取该 Bot 的红包；留空匹配群内 Bot 的领取按钮。"></label>
        <div class="auto-field wide"><div class="feature-field-heading"><span>监听群组</span><button class="outline-btn" type="button" data-red-packet-add-group>＋ 添加群组</button></div><div class="feature-input-list">${(rule.groups || ['']).map((group,i) => `<div class="feature-input-item">${featurePeerInput(group,`监听群组 ${i+1}`,'data-red-packet-group')}<button class="feature-remove-item" type="button" data-red-packet-remove-group="${i}" aria-label="移除群组 ${i+1}">×</button></div>`).join('')}</div><small>支持 ID、@用户名或公开 t.me 链接，填写后自动获取群名。最多 20 个群组，执行账号需已加入。</small></div>
      </div>
      <div class="cleanup-rule-runtime" data-red-packet-runtime role="status"></div>
      <details class="red-packet-options"><summary>响应频率与识别设置</summary><div class="auto-field-grid">
        <label class="auto-field"><span>/red 后刷新间隔 · ms</span><input type="number" data-red-packet-field="commandRefreshMs" min="100" max="5000" step="1" value="${rule.commandRefreshMs ?? 500}"><small>100–5000 ms；收到 /red 后开始补查红包消息，同群按有效规则的最短间隔刷新。</small></label>
        <label class="auto-field"><span>/red 后领取重试间隔 · ms</span><input type="number" data-red-packet-field="commandRetryMs" min="100" max="5000" step="1" value="${rule.commandRetryMs ?? Math.round(Math.max(250,(rule.retryInterval ?? 0.5)*500))}"><small>100–5000 ms；按钮出现立即领取，未确认结果时按此间隔重试。间隔包含请求耗时，仍等待上一次回复。</small></label>
        <div class="auto-field wide"><small>仅在收到 /red 后的本轮窗口内生效，成功、领完、失效或超时后停止。实时消息仍立即处理；这里设置请求间隔，不保证实际到账耗时。Telegram 未公布统一安全间隔，100 ms 仅为本项目设置下限；触发限流后按服务端要求等待。</small></div>
        <label class="auto-field"><span>实时等待窗口 · 秒</span><input type="number" data-red-packet-field="watchSeconds" min="30" max="600" step="1" value="${rule.watchSeconds ?? 120}"><small>30–600 秒；从收到 /red 开始计时，超时停止本轮刷新与领取。</small></label>
        <label class="auto-field"><span>未收到 /red 时的重试间隔 · 秒</span><input type="number" data-red-packet-field="retryInterval" min="0.5" max="5" step="0.1" value="${rule.retryInterval ?? 0.5}"><small>0.5–5 秒；直接发现 Bot 红包时使用，首次仍立即领取。</small></label>
        ${[['buttonKeywords','领取按钮识别词','好運連連\n领取红包\n领取'],['successKeywords','成功 / 已领取识别词','领取成功\n你已领取\n已经领取过'],['emptyKeywords','领完 / 失效识别词','已经被抢光\n红包已领完\n红包已过期']].map(([field,label,placeholder]) => `<label class="auto-field wide"><span>${label}</span><textarea rows="3" data-red-packet-words="${field}" aria-label="${label}" placeholder="${escapeHtml(placeholder)}">${escapeHtml((rule[field] || []).join('\n'))}</textarea><small>每行一个，最多 30 个，每个最多 80 字；留空使用默认识别词，填写后替换该类默认词。</small></label>`).join('')}
      </div></details>
    </article>`).join('') || `<div class="automation-empty">${config.users.length ? '点击“添加规则”，选择执行账号和监听群组。' : '请先添加并登录 Telegram 账号，再配置抢红包。'}</div>`;
  renderRedPacketStatus();
}
function renderRedPacketStatus() {
  $$('[data-red-packet-rule]').forEach(card => {
    const rule=redPacketRule(card.dataset.redPacketRule),element=card.querySelector('[data-red-packet-runtime]');
    if (!rule || !element) return;
    const groups=(automationState?.redPackets?.[rule.account]?.groups || []).filter(group=>group.ruleIds?.includes(rule.id));
    const sum=key=>groups.reduce((value,group)=>value+Number(group[key] || 0),0);
    const last=Math.max(0,...groups.map(group=>Number(group.lastReceivedAt || 0)));
    const active=automationState?.status==='running' && groups.length;
    const label=rule.enabled===false ? savedRuleEnabled(`packet:${rule.id}`) === false ? '规则已关闭' : togglingRuleKey === `packet:${rule.id}` ? '正在关闭规则…' : '规则已关闭 · 保存后生效' : active ? `已连接 ${groups.length} 个群组` : automationState?.status==='starting' ? '正在连接，请稍候' : '尚未确认群组连接，请查看规则日志';
    element.dataset.connection=rule.enabled===false ? 'disabled' : active ? 'connected' : 'pending';
    element.title=`运行状态对应已保存规则。未收到指令时，也会检测新红包按钮；无实时消息时每 5 秒补充检查新消息。${last ? ' 最近接收：'+formatDate(new Date(last*1000).toISOString()) : ''}`;
    element.innerHTML=`<strong><i class="rule-runtime-dot" aria-hidden="true"></i>${escapeHtml(label)}</strong><small class="rule-runtime-metrics"><span>已接收 <b>${sum('received')}</b> 条实时消息</span><span>/red <b>${sum('commands')}</b> 次</span><span>红包按钮 <b>${sum('packets')}</b> 个</span><span>备用检查 <b>${sum('fallbackChecks')}</b> 次</span></small>`;
  });
}
$('#open-red-packet').addEventListener('click',() => {readEditors();checkinEditorOpen=featureEditorOpen=cleanupEditorOpen=false;redPacketEditorOpen=true;renderFeatureCenter();});
$('#close-red-packet').addEventListener('click',() => {readEditors();redPacketEditorOpen=false;renderFeatureCenter();});
$('#add-red-packet').addEventListener('click',() => {
  readEditors();
  if (!config.users.length) {toast('先添加 Telegram 账号',true);return;}
  const rule = {id:crypto.randomUUID(),enabled:true,name:'',account:(config.users.find(user => user.sessionReady) || config.users[0]).session,groups:[''],botUsername:'',watchSeconds:120,retryInterval:0.5,commandRefreshMs:500,commandRetryMs:250,buttonKeywords:[],successKeywords:[],emptyKeywords:[]};
  config.automations.redPackets.push(rule);RuleCards.open(`packet:${rule.id}`);
  renderFeatureCenter();$('#red-packet-rules [data-red-packet-rule]:last-child [data-red-packet-field="name"]')?.focus();
});
$('#red-packet-rules').addEventListener('click',async event => {
  const button=event.target.closest('button'),card=event.target.closest('[data-red-packet-rule]');
  if (!button || !card) return;
  readEditors();const rule=redPacketRule(card.dataset.redPacketRule);if (!rule) return;
  if (button.hasAttribute('data-red-packet-remove')) {
    await deleteRuleConfig(card);return;
  } else if (button.hasAttribute('data-red-packet-add-group')) {
    if (rule.groups.length>=20) {toast('每条规则最多 20 个群组',true);return;}rule.groups.push('');
  } else if (button.hasAttribute('data-red-packet-remove-group')) {
    rule.groups.splice(Number(button.dataset.redPacketRemoveGroup),1);if (!rule.groups.length) rule.groups.push('');
  } else return;
  renderFeatureCenter();
});
$('#red-packet-rules').addEventListener('input',onFeaturePeerInput);
$('#red-packet-rules').addEventListener('paste',onFeaturePeerInput);
$('#red-packet-rules').addEventListener('focusout',onFeaturePeerInput);
$('#red-packet-rules').addEventListener('change',() => {readFeatureEditors();scheduleFeatureLookup(0);});
