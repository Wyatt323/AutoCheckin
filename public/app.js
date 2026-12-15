let config = null, committedConfig = null, configVersion = null;
document.querySelector('#admin-logout')?.addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
    document.body.style.visibility = 'hidden';
    location.replace('/login');
  } catch (error) { toast(error.message, true); }
});
let currentRun = null;
let activeRunRecords = [];
let busyRunAccounts = new Set();
const startingAccounts = new Set();
function receiveRunState(data) {
  currentRun = data.run;
  activeRunRecords = data.activeRuns || (['running','stopping'].includes(currentRun?.state) ? [currentRun] : []);
  busyRunAccounts = new Set(data.busyAccounts || activeRunRecords.flatMap(run => run.accounts || (run.account ? [run.account] : (config?.users || []).map(user => user.session))));
  if (typeof renderCleanupStatus === 'function') renderCleanupStatus(data.cleanupRuns || []);
}
function runBusy(account = null) {
  if (!account) return startingAccounts.size > 0 || busyRunAccounts.size > 0 || activeRunRecords.some(run => ['running','stopping'].includes(run.state));
  return startingAccounts.has('*') || startingAccounts.has(account) || busyRunAccounts.has(account);
}
let pythonVersion = null;
let currentView = 'overview';
let openModeIndex = null;
let automationState = null;
let checkinSchedulerState = null;
let savedCheckinSettings = new Map();
let savedRuleSettings = new Map(), savingRuleKey = null, togglingRuleKey = null;
let openAutoSelect = null;
let selectedAccountIndex = null;
let accountSection = 'settings';
let pollPending = false;
let savingConfig = false;
let startingRun = false;
let restoringRoute = false;
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
function lineIcon(name) {
  const paths = {
    menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
    close:'<path d="m6 6 12 12M6 18 18 6"/>',
    dashboard:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    features:'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><path d="M17.5 14v7M14 17.5h7"/>',
    account:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    bot:'<rect x="4" y="7" width="16" height="14" rx="4"/><path d="M12 7V3M8 13h.01M16 13h.01M9 17h6M1 12v4M23 12v4"/>',
    gift:'<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13"/><path d="M12 8H8a3 3 0 1 1 3-3l1 3Zm0 0h4a3 3 0 1 0-3-3l-1 3Z"/>',
    ai:'<path d="m12 3 2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6L12 3Z"/>',
    log:'<path d="M8 5h12M8 12h12M8 19h12M3 5h.01M3 12h.01M3 19h.01"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    login:'<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M15 15h3v3h3v3h-6M21 15h.01"/>',
    play:'<path d="m8 4 12 8-12 8V4Z"/>',
    message:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 6 9 7 9-7"/>',
    forward:'<path d="m13 4 7 7-7 7M20 11H9a5 5 0 0 0-5 5v4"/>',
    refresh:'<path d="M20 8a9 9 0 0 0-15-3L2 8m0-5v5h5M4 16a9 9 0 0 0 15 3l3-3m0 5v-5h-5"/>',
    edit:'<path d="m16 3 5 5-12 12-6 1 1-6L16 3ZM13 6l5 5"/>'
  };
  return `<svg class="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.ai}</svg>`;
}
document.querySelectorAll('[data-icon]').forEach(element => { element.innerHTML = lineIcon(element.dataset.icon); });
(() => {
  const small=window.matchMedia('(max-width: 900px)');
  const sidebar=$('#primary-navigation'),main=$('.main'),opener=$('#nav-drawer-open'),backdrop=$('#navigation-backdrop');
  let drawerOpen=false;
  function render() {
    const drawer=small.matches,open=drawer && drawerOpen;
    document.body.classList.toggle('nav-drawer-open',open);
    main.inert=open;
    backdrop.hidden=!open;
    opener.setAttribute('aria-expanded',String(open));
    sidebar.inert=drawer && !open;
    if(drawer)sidebar.setAttribute('aria-hidden',String(!open));else sidebar.removeAttribute('aria-hidden');
    if(open){sidebar.setAttribute('role','dialog');sidebar.setAttribute('aria-modal','true');sidebar.setAttribute('aria-label','主导航');}
    else {sidebar.removeAttribute('role');sidebar.removeAttribute('aria-modal');sidebar.removeAttribute('aria-label');}
  }
  function closeDrawer(restore=true) {
    const wasOpen=drawerOpen;drawerOpen=false;render();
    if(wasOpen && restore)opener.focus();
  }
  function openDrawer() {
    drawerOpen=true;window.UIControls?.close();render();
    sidebar.querySelector('.nav-item.active:not([hidden])')?.focus();
  }
  opener.addEventListener('click',openDrawer);
  $('#nav-drawer-close').addEventListener('click',()=>closeDrawer());
  backdrop.addEventListener('click',()=>closeDrawer());
  sidebar.addEventListener('click',event=>{if(event.target.closest('[data-view],a'))closeDrawer();});
  small.addEventListener('change',()=>{const contained=sidebar.contains(document.activeElement);closeDrawer(false);if(contained && small.matches)opener.focus();});
  document.addEventListener('keydown',event=>{
    if(!drawerOpen)return;
    if(event.key==='Escape'){event.preventDefault();closeDrawer();return;}
    if(event.key!=='Tab')return;
    const focusable=[...sidebar.querySelectorAll('a[href],button:not([disabled])')].filter(element=>element.getClientRects().length && !element.hidden);
    const first=focusable[0],last=focusable.at(-1);
    if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus();}
  });
  render();
})();
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const formatDate = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '—';
const statusText = { idle:'待运行', running:'运行中', stopping:'正在停止', completed:'已完成', partial:'部分成功', warning:'连接警告', failed:'运行失败', stopped:'已停止', cancelled:'已取消' };

function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.className = 'toast'; }, 3600);
}

let stateVersion = 'initial', stateEpoch = 0;
async function api(url, options = {}) {
  const writesConfig = ['/api/config','/api/rules'].includes(url) && options.method;
  if (writesConfig && configVersion) options.headers = {...options.headers, 'X-Config-Version':configVersion};
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  if (response.status === 401) {
    document.body.style.visibility = 'hidden';
    location.replace('/login');
    throw new Error('会话已过期，请重新登录');
  }
  const data = await response.json();
  if (data.mustChangePassword) { location.replace('/password'); throw new Error('请先修改密码'); }
  if (!response.ok) throw new Error(data.error || '请求失败');
  if (options.method && options.method !== 'GET') { stateEpoch++; stateVersion = 'initial'; }
  if (url === '/api/state?config=0') data.stateVersion = response.headers.get('X-State-Version');
  if (writesConfig && data.configVersion) configVersion = data.configVersion;
  return data;
}

function navigate(view, keepAccount = false, logAccount = null) {
  if (savingConfig && !togglingRuleKey && !savingRuleKey) { toast('正在保存配置，请稍候'); return; }
  if (['users','audit','admin-global-settings'].includes(view) && typeof webUser !== 'undefined' && webUser?.role !== 'admin') view = 'overview';
  if(typeof settingsNavigationAllowed==='function' && !settingsNavigationAllowed(view))return;
  if (view === 'bots') { openCheckinFeature(); return; }
  if (view === 'automation') {
    if (!config?.users.length) { navigate('accounts'); toast('先添加账号，再配置消息自动化'); return; }
    openAccount(selectedAccountIndex ?? 0, 'messages');
    return;
  }
  if (view === 'accounts' && !keepAccount) selectedAccountIndex = null;
  closeModeMenu();
  closeAutoSelect();
  window.UIControls?.close();
  if (config) readEditors();
  currentView = view;
  window.showStorage?.();
  window.refreshDashboard?.(true);
  if (config && view === 'accounts') renderConfig();
  if (view === 'activity' && typeof setRunLogScope === 'function') setRunLogScope(logAccount);
  $$('.nav-item').forEach(item => {
    const active = item.dataset.view === view;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current','page');else item.removeAttribute('aria-current');
  });
  $$('.view').forEach(item => item.classList.toggle('active', item.id === `view-${view==='admin-global-settings' ? 'global-settings' : view}`));
  $('#breadcrumb').textContent = ({ overview:'总览', accounts:selectedAccountIndex === null ? '账号管理' : config.users[selectedAccountIndex]?.name || '账号配置', features:'插件中心', ai:'AI 管理', activity:'运行日志', users:'用户管理', 'global-settings':'全局设置','admin-global-settings':'管理员全局设置', audit:'后台审计',notifications:'TG 通知',health:'运行健康监控' })[view];
  const hash = `#${view === 'activity' && logAccount ? `activity?account=${encodeURIComponent(logAccount)}` : view}`;
  if (!restoringRoute && location.hash !== hash) history.pushState(null,'',hash);
  schedulePeerLookup();
  if (view === 'activity') renderRun();
  if (view === 'audit' && typeof loadAuditUsers === 'function') loadAuditUsers();
  if (view === 'notifications' && typeof loadNotificationSettings === 'function') loadNotificationSettings();
  if (view === 'health' && typeof loadHealth === 'function') loadHealth();
  if (view === 'ai' && typeof loadAISettings === 'function') loadAISettings().catch(error=>toast(error.message,true));
  if (['global-settings','admin-global-settings'].includes(view) && typeof loadSystemSettings === 'function') loadSystemSettings().catch(error=>toast(error.message,true));
  if (view === 'features' && typeof renderFeatureCenter === 'function') renderFeatureCenter();
}

function restoreLocationRoute() {
  if (!config) return;
  const [hash, query] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  restoringRoute = true;
  try {
    if (hash === 'features' && params.get('plugin') === 'checkin') {
      const index = config.users.findIndex(user => user.session === params.get('account'));
      openCheckinFeature(index < 0 ? null : index, params.get('section'));
    } else {
      if (hash === 'features') checkinEditorOpen = false;
      const view = ['overview','bots','accounts','features','ai','automation','activity','users','global-settings','admin-global-settings','audit','notifications','health'].includes(hash) ? hash : 'overview';
      navigate(view, false, view === 'activity' ? params.get('account') : null);
    }
  } finally { restoringRoute = false; }
}
window.addEventListener('hashchange', restoreLocationRoute);

function openAccount(index, section = 'settings') {
  if (!config?.users[index]) return;
  readEditors();
  if (section === 'logs') { openAccountLogs(config.users[index].session); return; }
  if (['bots','checkins'].includes(section)) { openCheckinFeature(index, section); return; }
  selectedAccountIndex = index;
  accountSection = ['settings','messages'].includes(section) ? section : 'settings';
  navigate('accounts', true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showAccountSection(section) {
  if (section === 'logs') { openAccount(selectedAccountIndex, 'logs'); return; }
  if (['bots','checkins'].includes(section)) { openCheckinFeature(selectedAccountIndex, section); return; }
  section = ['settings','messages'].includes(section) ? section : 'settings';
  accountSection = section;
  $('#account-editor').hidden = section !== 'settings';
  $$('#account-tabs [data-account-section]').forEach(button => button.classList.toggle('active', button.dataset.accountSection === section));
  $$('#account-editor .account-pane,[data-account-pane="messages"]').forEach(pane => { pane.hidden = pane.dataset.accountPane !== section; });
  schedulePeerLookup();
}

function renderAccountBots(user, accountIndex) {
  const folderMode = user.botSource ? user.botSource === 'folder' : Boolean(user.dialogFolder);
  const rows = user.bots.length ? user.bots.map((bot, botIndex) => `
    <tr data-bot-index="${botIndex}"><td data-label="Bot 用户名"><input class="cell-input" data-field="name" value="${escapeHtml(bot.name)}" placeholder="@example_bot" aria-label="Bot 用户名"></td>
    <td data-label="签到方式"><button type="button" class="mode-trigger" data-mode-trigger="${accountIndex}:${botIndex}" role="combobox" aria-label="签到方式" aria-haspopup="listbox" aria-controls="mode-menu" aria-expanded="false"><span class="mode-icon">${bot.mode === 'command' ? '⌘' : '↖'}</span><span class="mode-label">${bot.mode === 'command' ? '发送命令' : '点击按钮'}</span><span class="mode-chevron" aria-hidden="true"></span></button></td>
    <td data-label="命令"><input class="cell-input" data-field="command" value="${escapeHtml(bot.command || '/sign')}" ${bot.mode === 'button' ? 'disabled' : ''} aria-label="签到命令"></td>
    <td data-label="备注"><input class="cell-input bot-note" data-field="note" value="${escapeHtml(bot.note || '')}" placeholder="用途或站点名称" maxlength="200" aria-label="Bot 备注"></td>
    <td data-label="独立定时 · 北京时间"><div class="bot-own-schedule"><label class="auto-switch bot-schedule-switch"><input type="checkbox" data-bot-schedule-enabled aria-label="${escapeHtml(bot.name || 'Bot')} 独立每日签到" ${bot.schedule?.enabled ? 'checked' : ''} ${folderMode ? 'disabled' : ''}><i aria-hidden="true"></i><span>独立</span></label><input type="time" step="1" data-bot-schedule-time value="${escapeHtml(bot.schedule?.time || '09:00:00')}" ${!bot.schedule?.enabled || folderMode ? 'disabled' : ''} aria-label="${escapeHtml(bot.name || 'Bot')} 独立签到时间"></div></td>
    <td><button class="delete-btn" data-delete="bot" data-account-index="${accountIndex}" data-index="${botIndex}">删除</button></td></tr>`).join('') : '<tr class="table-empty-row"><td colspan="6">此账号还没有 Bot，点击右上角添加。</td></tr>';
  const discovered = (user.discoveredBots || []).slice().sort((a,b) => String(a.bot).localeCompare(String(b.bot))).map(item => `<tr><td data-label="Bot">${escapeHtml(item.bot)}</td><td data-label="签到方式"><span class="discovery-method ${item.mode === 'unsupported' ? 'muted' : ''}">${escapeHtml(({button:'按钮签到', command:item.command, unsupported:'无需签到 · 跳过', unknown:'尚未确认'})[item.mode] || '尚未确认')}</span></td><td data-label="最近结果">${escapeHtml(({success:'已成功', failed:'执行失败', no_method:'未发现签到方式', unconfirmed:'无有效响应'})[item.lastResult] || '—')}</td><td class="record-actions-cell"><button type="button" class="text-link" data-reset-discovery="${escapeHtml(item.bot)}" data-account-index="${accountIndex}">重新识别</button></td></tr>`).join('');
  return `<section class="bot-source-settings"><div><h3>签到目标来源</h3><p>每个 Bot 处理完成后，随机等待 5–15 秒再处理下一个。</p></div><div class="bot-source-fields"><label class="field"><span>Bot 来源</span><select data-bot-source aria-label="Bot 来源"><option value="configured" ${!folderMode ? 'selected' : ''}>手动配置列表</option><option value="folder" ${folderMode ? 'selected' : ''}>Telegram 对话分组</option></select></label><label class="field" ${!folderMode ? 'hidden' : ''}><span>Telegram 对话分组</span><input data-dialog-folder value="${escapeHtml(user.dialogFolder || '')}" placeholder="填写分组名称或数字 ID"><small>仅轮询此分组中的 Bot，不执行下方手动配置列表。首次探测按钮、/sign 和 /checkin，之后使用已记录的方式。</small></label></div></section>${folderMode ? `<div class="notice"><span>ⓘ</span><p>分组轮询模式已开启。手动 Bot 列表及其独立定时暂不执行；没有有效响应的 Bot 会保留为待确认，不会直接永久跳过。</p></div><section class="discovered-bots"><div class="account-bots-head"><strong>分组识别记录 <span class="count-pill">${user.discoveredBots?.length || 0}</span></strong><button class="outline-btn" type="button" data-refresh-discovery="${accountIndex}">刷新记录</button></div>${discovered ? `<div class="table-wrap"><table><thead><tr><th>Bot</th><th>签到方式</th><th>最近结果</th><th></th></tr></thead><tbody>${discovered}</tbody></table></div>` : '<p class="discovery-empty">首次执行分组签到后，识别结果会显示在这里。</p>'}</section>` : ''}<div class="account-bots-head"><div><strong>Bot 管理 <span class="count-pill">${user.bots.length}</span></strong><small>独立定时 Bot 不参与账号整体定时；手动签到仍可执行。时间按北京时间。</small></div><button class="outline-btn" data-add-bot="${accountIndex}">＋ 添加 Bot</button></div><div class="table-wrap"><table class="bot-table"><thead><tr><th>Bot 用户名</th><th>签到方式</th><th>命令</th><th>备注</th><th>独立定时 · 北京时间</th><th></th></tr></thead><tbody class="account-bot-table">${rows}</tbody></table></div>`;
}

function scheduleTimeFields(item, kind, account = '') {
  const random = item.repeat === 'daily' && item.timeMode === 'random';
  return `${item.repeat === 'daily' ? `<label class="auto-field"><span>时间模式</span><select data-field="timeMode" data-time-mode="${kind}"><option value="fixed" ${!random ? 'selected' : ''}>固定时间</option><option value="random" ${random ? 'selected' : ''}>每日区间随机</option></select></label>` : ''}${random ? `<label class="auto-field"><span>区间开始 · 北京时间</span><input data-field="rangeStart" type="time" step="1" value="${escapeHtml(item.rangeStart || '09:00:00')}"></label><label class="auto-field"><span>区间结束 · 北京时间</span><input data-field="rangeEnd" type="time" step="1" value="${escapeHtml(item.rangeEnd || '10:30:00')}"></label>` : `<label class="auto-field"><span>${item.repeat === 'once' ? '执行时间' : '每日时间'} · 北京时间</span><input data-field="time" type="${item.repeat === 'once' ? 'datetime-local' : 'time'}" step="1" value="${escapeHtml(item.time || '')}"></label>`}<small data-planned-kind="${kind}" data-planned-id="${escapeHtml(item.id)}" data-planned-account="${escapeHtml(item.account || account || '')}"></small>`;
}
function renderPlannedTimes() {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  $$('[data-planned-id]').forEach(element => {
    const plans = element.dataset.plannedKind === 'checkin' ? checkinSchedulerState?.planned : automationState?.planned;
    const plan = plans?.find(plan => plan.account === element.dataset.plannedAccount && plan.ruleId === element.dataset.plannedId && plan.date === today);
    const row = element.closest('.checkin-rule,.automation-card');
    const mode = row?.querySelector('[data-field="timeMode"]')?.value;
    const enabled = row?.querySelector('[data-field="enabled"]')?.checked;
    element.textContent = mode === 'random' ? (enabled === false ? '计划已关闭' : plan ? `今日抽中：${plan.time}（北京时间）` : '今日抽中：等待保存并启动计划') : '';
  });
}
function renderCheckinSchedules(user, accountIndex) {
  const schedules = user.checkinSchedules || [];
  const rows = schedules.length ? schedules.map((item, index) => `
    <div class="checkin-rule" data-checkin-index="${index}">
      <div class="checkin-rule-head"><strong>任务 ${index + 1}</strong><div class="automation-card-actions"><label class="auto-switch"><input type="checkbox" data-field="enabled" ${item.enabled !== false ? 'checked' : ''}><i></i>启用</label><button class="delete-btn" data-delete="checkin" data-account-index="${accountIndex}" data-index="${index}">删除</button></div></div>
      <div class="checkin-rule-fields"><div class="auto-field"><span>执行频率</span><div class="checkin-segments" role="group" aria-label="执行频率"><button type="button" data-checkin-repeat="daily" data-account-index="${accountIndex}" data-index="${index}" aria-pressed="${item.repeat === 'daily'}">每天</button><button type="button" data-checkin-repeat="once" data-account-index="${accountIndex}" data-index="${index}" aria-pressed="${item.repeat === 'once'}">仅一次</button></div></div>${scheduleTimeFields(item, 'checkin', user.session)}</div>
    </div>`).join('') : '<div class="automation-empty">还没有定时签到任务。添加后会自动运行此账号的全部签到 Bot。</div>';
  return `<div class="account-bots-head checkin-head"><div><strong>定时任务管理 <span class="count-pill">${schedules.length}</span></strong><small>按北京时间执行此账号的签到 Bot；一次性任务过期 5 分钟后不补跑。</small></div><button class="outline-btn" data-add-checkin="${accountIndex}">＋ 添加任务</button></div><div class="checkin-rules">${rows}</div>`;
}

function accountAvatar(user) {
  const initial = escapeHtml((user.name || '?').slice(0, 1).toUpperCase());
  const url = user.profile?.avatarUrl;
  return `<span class="account-avatar-initial" aria-hidden="true">${initial}</span>${typeof url === 'string' && url.startsWith('/api/accounts/avatar?') ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(user.name || '账号')}的 Telegram 头像" loading="lazy" decoding="async">` : ''}`;
}
document.addEventListener('error', event => {
  if (event.target.matches?.('.account-tile-avatar img,.account-detail-avatar img')) event.target.remove();
}, true);

function renderConfig() {
  closeModeMenu();
  closeAutoSelect();
  $('#stat-users').textContent = config.users.length;
  $('#stat-bots').textContent = config.users.reduce((sum, user) => sum + user.bots.length, 0);
  $('#stat-providers').textContent = config.useSystemAI ? (config.systemProviderId ? 1 : (config.system?.activeProviderIds?.length ?? config.system?.providers?.length ?? 0)) : config.providers.length;
  const providerChoice=$('#system-provider-choice');
  providerChoice.innerHTML='<option value="">按当前默认列表顺序尝试</option>'+(config.system?.providers || []).map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.source ? (p.source==='personal' ? ' · 我的' : ' · 管理员') : ''}</option>`).join('');
  if(config.systemProviderId && !(config.system?.providers || []).some(p=>p.id===config.systemProviderId))providerChoice.add(new Option('原提供商已不可用，请重新选择',config.systemProviderId));
  providerChoice.value=config.systemProviderId || '';
  const activeAI=(config.system?.providers || []).filter(p=>config.systemProviderId ? p.id===config.systemProviderId : !config.system.activeProviderIds || config.system.activeProviderIds.includes(p.id));
  const aiScope=config.systemProviderId ? `指定提供商 · ${activeAI[0]?.source==='personal' ? '我的服务' : '管理员服务'}` : config.system?.sources?.ai==='personal' ? '我的 AI 配置' : '继承管理员配置';
  $('#system-ai-summary').textContent=activeAI.length ? `${aiScope} · ${activeAI.map(p=>p.name).join('、')}` : config.systemProviderId ? '所选提供商已不可用，请重新选择并保存。' : '尚未配置 AI 提供商，请在上方添加，或由管理员配置项目默认服务。';
  $('#account-list').innerHTML = config.users.map((user, index) => {
    return `<article class="account-tile" data-account-index="${index}"><button type="button" class="account-tile-main" data-open-account="${index}" data-section="settings"><span class="account-tile-top"><span class="account-tile-avatar">${accountAvatar(user)}</span><span class="account-tile-title"><strong>${escapeHtml(user.name || '新账号')}</strong><small>${escapeHtml(user.profile?.username ? `@${user.profile.username}` : user.session || '待设置 Session')}</small></span><span class="account-health ${user.sessionReady && (!user.sessionStatus || user.sessionStatus==='verified') ? 'ready' : 'pending'}">${({unverified:'○ 待验证',offline:'○ 离线',login_required:'○ 待登录'})[user.sessionStatus] || (user.sessionReady ? '● 正常' : '○ 待登录')}</span></span><span class="account-tile-info"><span><small>Telegram 用户 ID</small><strong>${escapeHtml(user.profile?.userId || (user.sessionReady ? '待同步' : '登录后获取'))}</strong></span><span><small>数据中心 DC</small><strong title="当前 Telegram Session 连接的数据中心">${user.profile?.dcId ? `DC ${escapeHtml(user.profile.dcId)}` : '—'}</strong></span><span><small>签到 Bot</small><strong>${user.bots.length} 个</strong></span><span><small>资料更新</small><strong>${user.profile?.updatedAt ? escapeHtml(formatDate(user.profile.updatedAt)) : '尚未同步'}</strong></span></span><span class="account-tile-activity"><span>签到状态</span><strong></strong><small></small></span></button><div class="account-tile-actions"><button type="button" data-login-account="${index}" title="Telegram 登录">${lineIcon('login')}<span>登录</span></button><button type="button" data-open-account="${index}" data-section="messages" title="定时消息">${lineIcon('message')}<span>消息</span></button><button type="button" data-open-account="${index}" data-section="logs" title="账号运行日志">${lineIcon('log')}<span>日志</span></button><button type="button" data-profile-account="${index}" ${!user.sessionReady ? 'disabled' : ''} title="同步 Telegram 头像、用户 ID 和 DC">${lineIcon('refresh')}<span>同步资料</span></button><button type="button" data-open-account="${index}" data-section="settings" title="账号资料">${lineIcon('edit')}<span>资料</span></button></div></article>`;
  }).join('') || '<div class="automation-empty">还没有账号。点击右上角添加账号。</div>';
  SortableLists.mount($('#account-list'),{scope:'accounts',selector:'.account-tile',
    key:card=>config.users[Number(card.dataset.accountIndex)]?.session,
    label:card=>config.users[Number(card.dataset.accountIndex)]?.name || '账号',
    handleTarget:card=>{let bar=card.querySelector('.account-sort-bar');if(!bar){bar=document.createElement('div');bar.className='account-sort-bar';bar.innerHTML='<small>账号排序</small>';card.prepend(bar);}return bar;}});
  window.refreshDashboard?.();
  if (selectedAccountIndex !== null && !config.users[selectedAccountIndex]) selectedAccountIndex = null;
  $('#account-overview').hidden = selectedAccountIndex !== null;
  $('#account-detail').hidden = selectedAccountIndex === null;
  if (selectedAccountIndex === null) $('#account-editor').replaceChildren();
  if (selectedAccountIndex !== null) {
    const user = config.users[selectedAccountIndex];
    $('.account-detail-avatar').innerHTML = accountAvatar(user);
    $('#account-profile-refresh').dataset.profileAccount = selectedAccountIndex;
    $('#account-profile-refresh').disabled = !user.sessionReady;
    $('#account-detail-name').textContent = user.name || '新账号';
    $('#account-detail-subtitle').textContent = `${user.profile ? `TG ID ${user.profile.userId} · DC ${user.profile.dcId}` : user.sessionReady ? 'Telegram 资料待同步' : '等待登录 Session'} · ${user.bots.length} 个 Bot · ${(user.checkinSchedules || []).length} 个签到计划`;
    $('#account-editor').innerHTML = `<article class="account-card" data-index="${selectedAccountIndex}"><section class="account-pane" data-account-pane="settings"><div class="account-editor-title"><div><h2>账号资料</h2><p>维护 Telegram Session 与 API 凭据。</p></div><button class="delete-btn" data-delete="user" data-index="${selectedAccountIndex}">删除账号</button></div><div class="notice"><span>ⓘ</span><p>先保存全局或账号 API 凭据，再点击登录并使用 Telegram 手机客户端扫码。</p><button type="button" class="outline-btn" data-login-account="${selectedAccountIndex}">登录 Telegram</button></div><div class="field-grid account-fields"><label class="field"><span>显示名称</span><input data-field="name" value="${escapeHtml(user.name)}" placeholder="账号名称"></label><label class="field"><span>Session 名称</span><input data-field="session" value="${escapeHtml(user.session)}" placeholder="例如 myaccount"></label><label class="field"><span>Telegram API ID</span><input data-field="apiId" value="${escapeHtml(user.apiId)}" inputmode="numeric" placeholder="留空继承全局 API ID"></label><label class="field"><span>API Hash</span><input data-field="apiHash" type="password" value="${escapeHtml(user.apiHash || '')}" placeholder="${user.hasApiHash ? '已保存 · 留空保持不变' : '留空继承全局 Hash'}" autocomplete="new-password"></label></div></section></article>`;
    const fields = $('#account-editor .account-fields');
    const proxyField=document.createElement('label');proxyField.className='field account-proxy-field';
    proxyField.innerHTML=`<span>出口代理</span><select data-field="proxyId" aria-label="账号出口代理"><option value="">跟随全局默认出口</option>${(config.system?.proxies || []).map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} · ${escapeHtml(p.type.toUpperCase())}${p.source ? (p.source==='personal' ? ' · 我的' : ' · 管理员') : ''}</option>`).join('')}</select><small>此账号的登录、签到、消息自动化、功能插件和 AI 请求使用此出口；保存后生效。</small>`;
    const proxySelect=proxyField.querySelector('select');
    if(user.proxyId && !(config.system?.proxies || []).some(p=>p.id===user.proxyId))proxySelect.add(new Option('原代理已不可用，请重新选择',user.proxyId));
    proxySelect.value=user.proxyId || '';fields.append(proxyField);

    const controls = document.createElement('div');
    controls.className = 'notice credential-controls';
    controls.innerHTML = `<div><label class="credential-choice"><input type="checkbox" data-use-global ${user.useGlobalCredentials ? 'checked' : ''}><span><strong>使用全局 Telegram API</strong><small>保存后清除当前账号的 API 覆盖，改用全局配置。</small></span></label><p data-credential-status></p><p>未填写的字段逐项继承全局；已有 Hash 输入留空保持原覆盖。</p><button type="button" class="outline-btn" data-clear-api-hash>清空账号 Hash 覆盖，改用全局 Hash</button></div>`;
    fields.before(controls);
    const updateCredentials = () => {
      const inherited = controls.querySelector('[data-use-global]').checked;
      fields.querySelector('[data-field="apiId"]').disabled = inherited;
      fields.querySelector('[data-field="apiHash"]').disabled = inherited;
      const idOwn = !inherited && Boolean(fields.querySelector('[data-field="apiId"]').value.trim());
      const hashOwn = !inherited && !user.clearApiHash && Boolean(user.hasApiHash || fields.querySelector('[data-field="apiHash"]').value.trim());
      controls.querySelector('[data-credential-status]').textContent = `API ID：${idOwn ? '账号覆盖' : '继承全局'} · API Hash：${hashOwn ? '账号覆盖' : '继承全局'}`;
    };
    controls.querySelector('[data-use-global]').addEventListener('change', updateCredentials);
    fields.querySelector('[data-field="apiId"]').addEventListener('input', updateCredentials);
    fields.querySelector('[data-field="apiHash"]').addEventListener('input', () => { user.clearApiHash = false; updateCredentials(); });
    controls.querySelector('[data-clear-api-hash]').addEventListener('click', () => { user.clearApiHash = true; fields.querySelector('[data-field="apiHash"]').value = ''; fields.querySelector('[data-field="apiHash"]').placeholder = '保存后继承全局 Hash'; updateCredentials(); });
    updateCredentials();
    showAccountSection(accountSection);
  }
  renderAutomation();
  renderCheckinStatus();
  if (typeof renderFeatureCenter === 'function') renderFeatureCenter();
}

function renderCheckinStatus() {
  renderPlannedTimes();
  $$('.account-tile[data-account-index]').forEach(element => {
    const user = config.users[Number(element.dataset.accountIndex)];
    if (!user) return;
    const status = accountCheckinStatus(user);
    element.querySelector('.account-tile-activity strong').textContent = status.text;
    element.querySelector('.account-tile-activity small').textContent = status.history || '暂无定时签到记录';
  });
  $$('.checkin-status').forEach(element => {
    const user = config.users[Number(element.dataset.checkinStatus)];
    if (!user) return;
    const status = accountCheckinStatus(user);
    element.innerHTML = `<span>${escapeHtml(status.text)}</span>${status.history ? `<span class="checkin-history${status.error ? ' error' : ''}">${escapeHtml(status.history)}</span>` : ''}`;
  });
}

function checkinSettingsSignature(user) {
  return JSON.stringify({
    folder: user.botSource ? user.botSource === 'folder' : Boolean(user.dialogFolder),
    retry: user.checkinRetry || {mode:'limited',count:0,interval:30},
    schedules: (user.checkinSchedules || []).map(rule => [rule.id, rule.enabled !== false]),
    bots: (user.bots || []).map(bot => [bot.name, Boolean(bot.schedule?.enabled)])
  });
}

function rememberSavedCheckinSettings(source = config) {
  savedCheckinSettings = new Map(source.users.map(user => [user.session, checkinSettingsSignature(user)]));
  savedRuleSettings = new Map(allRuleContexts(source).map(context => [context.key, ruleSignature(context.rule)]));
  if(typeof rememberSavedCleanupSettings === 'function')rememberSavedCleanupSettings(source);
}

function accountCheckinStatus(user) {
  const enabled = (user.checkinSchedules || []).filter(rule => rule.enabled !== false).length;
  const folderMode = user.botSource ? user.botSource === 'folder' : Boolean(user.dialogFolder);
  const independent = folderMode ? 0 : (user.bots || []).filter(bot => bot.schedule?.enabled).length;
  let text = enabled ? `账号定时已启用 · ${enabled} 个任务` : '账号定时已关闭';
  if (independent) text += ` · ${independent} 个 Bot 独立定时已启用`;
  if (savedCheckinSettings.get(user.session) !== checkinSettingsSignature(user)) text += '（未保存，保存后生效）';
  const active = activeRunRecords.find(run => (run.accounts || [run.account]).includes(user.session));
  if (runBusy(user.session)) {
    const cleanupActive = typeof cleanupRuns !== 'undefined' && cleanupRuns.some(run=>run.account===user.session && ['running','stopping'].includes(run.state));
    text += cleanupActive ? ' · 群成员清理任务运行中' : active?.state === 'stopping' ? ' · 当前签到正在停止' : active?.state === 'running' ? ' · 当前签到运行中' : ' · 正在准备签到';
  }
  const event = checkinSchedulerState?.events?.filter(item => item.account === user.session).at(-1);
  return {
    text,
    history: event ? `上次调度：${event.message.replace(/已启动$/, '已触发')} · ${formatDate(event.time)}` : '',
    error: event?.level === 'error'
  };
}

function accountLabel(session) {
  const user = config.users.find(item => item.session === session);
  return user ? `${user.name} (${user.session})` : '选择账号';
}

function autoSelect(kind, index, field, label) {
  return `<button type="button" class="auto-select-trigger" data-auto-select="${kind}" data-index="${index}" data-field="${field}" role="combobox" aria-label="${label}" aria-haspopup="listbox" aria-expanded="false"><span>${escapeHtml(label)}</span></button>`;
}

function ruleTimeSummary(rule) {
  if (rule.repeat === 'once') return `仅一次 · ${(rule.time || '待设置时间').replace('T', ' ')}`;
  return rule.timeMode === 'random'
    ? `每天随机 ${rule.rangeStart || '09:00:00'}–${rule.rangeEnd || '10:30:00'}`
    : `每天 ${rule.time || '待设置时间'}`;
}

function refreshRuleCards(target = null) {
  if (!config) return;
  const cards = selector => target ? (target.matches(selector) ? [target] : []) : $$(selector);
  const peerLabel = (account, value) => peerNames.get(peerKey(account, value || ''))?.title || value || '待设置';
  cards('#schedule-list [data-auto-kind="schedules"]').forEach(card => {
    const rule = config.automations.schedules[Number(card.dataset.index)];
    if (rule) RuleCards.enhance(card, {key:`message:${rule.id}`,title:rule.name?.trim() || `定时消息 ${Number(card.dataset.index) + 1}`,
      summary:`${accountLabel(rule.account)} · ${peerLabel(rule.account, rule.target)} · ${ruleTimeSummary(rule)}（北京时间）`});
  });
  cards('#checkin-config-editor [data-checkin-index]').forEach(card => {
    const user = config.users[Number(card.closest('[data-checkin-account]').dataset.checkinAccount)];
    const rule = user?.checkinSchedules[Number(card.dataset.checkinIndex)];
    if (rule) RuleCards.enhance(card, {key:`checkin:${user.session}:${rule.id}`,title:`签到任务 ${Number(card.dataset.checkinIndex) + 1}`,
      summary:`${accountLabel(user.session)} · ${ruleTimeSummary(rule)}（北京时间）`});
  });
  const groups = [
    ['[data-feature-rule]', 'featureRule', config.automations.forwardPins || [], 'forward', '转发规则'],
    ['[data-cleanup-rule]', 'cleanupRule', config.plugins?.zeroSpeakers || [], 'cleanup', '清理规则'],
    ['[data-red-packet-rule]', 'redPacketRule', config.automations.redPackets || [], 'packet', '红包规则']
  ];
  for (const [selector, attribute, rules, kind, label] of groups) cards(selector).forEach(card => {
    const index = rules.findIndex(rule => rule.id === card.dataset[attribute]), rule = rules[index];
    if (!rule) return;
    const detail = kind === 'forward'
      ? `${rule.sources?.filter(Boolean).length || 0} 个来源 → ${peerLabel(rule.account, rule.target)} · ${rule.keywords?.length ? rule.keywords.length+' 个关键词' : '全部新消息'}${rule.pinAfterForward ? ' · 转发后置顶' : ''}`
      : kind === 'cleanup' ? `${peerLabel(rule.account, rule.group)} · 手动检测`
      : `${rule.groups?.filter(Boolean).length || 0} 个群组 · ${(rule.groups || []).filter(Boolean).slice(0,2).map(value => peerLabel(rule.account,value)).join('、') || '待设置群组'} · ${rule.botUsername || '/red 自动领取'}`;
    RuleCards.enhance(card, {key:`${kind}:${rule.id}`,title:rule.name || `${label} ${index + 1}`,summary:`${accountLabel(rule.account)} · ${detail}`});
  });
  if (target) return renderRuleActions(target);
  const sortableRules=(list,scope,selector)=>SortableLists.mount(list,{scope,selector,key:card=>card.dataset.ruleKey,label:card=>card.querySelector('[data-rule-title]')?.textContent || '规则',handleTarget:card=>card.querySelector('.automation-card-head,.checkin-rule-head')});
  if(config.users[selectedAccountIndex])sortableRules($('#schedule-list'),`message:${config.users[selectedAccountIndex].session}`,'[data-auto-kind="schedules"]');
  $$('#checkin-config-editor [data-checkin-account]').forEach(editor=>{
    const user=config.users[Number(editor.dataset.checkinAccount)];if(!user)return;
    sortableRules(editor.querySelector('.checkin-rules'),`checkin:${user.session}`,'[data-checkin-index]');
    SortableLists.mount(editor.querySelector('.account-bot-table'),{scope:`bots:${user.session}`,selector:'[data-bot-index]',key:row=>String(user.bots[Number(row.dataset.botIndex)]?.name || '').trim().toLowerCase(),label:row=>user.bots[Number(row.dataset.botIndex)]?.note || user.bots[Number(row.dataset.botIndex)]?.name || 'Bot',handleTarget:row=>{row.cells[0].classList.add('bot-sort-cell');return row.cells[0];}});
  });
  for(const [id,scope,selector] of [['forward-pin-rules','forward','[data-feature-rule]'],['zero-speakers-rules','cleanup','[data-cleanup-rule]'],['red-packet-rules','packet','[data-red-packet-rule]']])sortableRules(document.getElementById(id),scope,selector);
  renderRuleActions();
}

function allRuleContexts(source = config) {
  if (!source) return [];
  const result = [];
  for (const [kind,list] of [['packet',source.automations.redPackets],['forward',source.automations.forwardPins],['message',source.automations.schedules],['cleanup',source.plugins?.zeroSpeakers]]) {
    for (const rule of list || []) result.push({kind,id:rule.id,rule,list,key:`${kind}:${rule.id}`});
  }
  for (const user of source.users) for (const rule of user.checkinSchedules || []) {
    result.push({kind:'checkin',id:rule.id,account:user.session,rule,list:user.checkinSchedules,key:`checkin:${user.session}:${rule.id}`});
  }
  return result;
}
// Stable key order avoids marking a rule dirty when a form reconstructs its object.
function ruleSignature(rule) {
  // Compare editor defaults and the browser's minute-only representation of zero seconds.
  let comparable = rule.repeat === 'daily' ? {...rule,timeMode:rule.timeMode || 'fixed'}
    : rule.repeat === 'once' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(rule.time || '') ? {...rule,time:rule.time.slice(0,-3)} : rule;
  // Legacy packet records reach /api/state unchanged. Reading their rendered defaults
  // must not create a draft, but editing either interval must still count as a change.
  if (Array.isArray(rule.groups)) comparable = {...comparable,
    commandRefreshMs:rule.commandRefreshMs ?? 500,
    commandRetryMs:rule.commandRetryMs ?? Math.round(Math.max(250,(rule.retryInterval ?? 0.5)*500))};
  return JSON.stringify(comparable,Object.keys(comparable).sort());
}
function ruleContext(card) { return allRuleContexts().find(context => context.key === card?.dataset.ruleKey); }
function savedRuleEnabled(key) { const saved=savedRuleSettings.get(key);return saved ? JSON.parse(saved).enabled !== false : undefined; }
function ruleEnabledInput(card) { return card.querySelector('.automation-card-head input[data-field="enabled"],.checkin-rule-head input[data-field="enabled"],[data-feature-field="enabled"],[data-red-packet-field="enabled"]'); }
function renderRuleActions(target = null) {
  const blocked = savingConfig || runBusy() || (typeof loginState !== 'undefined' && loginState?.active);
  const cards = target ? [target] : $$('[data-rule-key]');
  if (!cards.length) return;
  const contexts = new Map(allRuleContexts().map(context => [context.key,context]));
  cards.forEach(card => {
    const context = contexts.get(card.dataset.ruleKey);if (!context) return;
    const dirty = savedRuleSettings.get(context.key) !== ruleSignature(context.rule);
    const label = togglingRuleKey === context.key ? context.rule.enabled === false ? '正在关闭…' : '正在启用…' : savingRuleKey === context.key ? '正在保存…' : dirty ? '未保存修改' : '已保存';
    const status = card.querySelector('[data-rule-save-status]');
    if (status.textContent !== label) status.textContent = label;
    status.dataset.dirty = String(dirty);
    status.dataset.saved = String(label === '已保存');
    card.querySelector('[data-rule-save]').disabled = Boolean(blocked) || !dirty;
    const enabledInput=ruleEnabledInput(card);
    if(enabledInput){enabledInput.disabled=Boolean(blocked);enabledInput.title=savedRuleSettings.has(context.key) ? '点击立即保存启用状态，不提交其他修改' : '新规则首次保存后生效';}
    card.querySelectorAll('[data-feature-remove],[data-red-packet-remove],[data-cleanup-remove],[data-delete="schedule"],[data-delete="checkin"]').forEach(button => {button.disabled=Boolean(blocked);});
  });
}
async function toggleRuleEnabled(card, input) {
  const context=ruleContext(card);if(!context)return;
  const previous=savedRuleEnabled(context.key),enabled=input.checked;
  if(previous===undefined){refreshRuleCards();return;}
  if(savingConfig){input.checked=previous;context.rule.enabled=previous;return;}
  savingConfig=true;togglingRuleKey=context.key;renderRun();
  try {
    const data=await api('/api/rules',{method:'PATCH',body:JSON.stringify({kind:context.kind,id:context.id,account:context.account,enabled})});
    readEditors();
    const current=allRuleContexts().find(item=>item.key===context.key);
    if(current)current.rule.enabled=data.rule.enabled;
    rememberSavedRule(context,data.rule);
    automationState=data.automation;checkinSchedulerState=data.checkinScheduler;
    toast(enabled ? '规则已启用' : '规则已关闭');
  }catch(error){
    let restored=previous;
    // A response can fail after persistence; reconcile only this flag, keeping all drafts.
    try {
      const data=await api('/api/state');
      const saved=allRuleContexts(data.config).find(item=>item.key===context.key);
      if(saved){restored=saved.rule.enabled!==false;rememberSavedRule(context,saved.rule);}
      automationState=data.automation;checkinSchedulerState=data.checkinScheduler;
    }catch{}
    readEditors();
    const current=allRuleContexts().find(item=>item.key===context.key);
    if(current)current.rule.enabled=restored;
    toast(error.message,true);
  }finally{
    const current=allRuleContexts().find(item=>item.key===context.key);
    $$('[data-rule-key]').filter(item=>item.dataset.ruleKey===context.key).forEach(item=>{const control=ruleEnabledInput(item);if(control && current)control.checked=current.rule.enabled!==false;});
    savingConfig=false;togglingRuleKey=null;refreshRuleCards();renderAutomationState();renderCheckinStatus();renderRun();
  }
}
function rememberSavedRule(context, rule) {
  const saved = allRuleContexts(committedConfig).find(item=>item.key===context.key);
  if (saved) saved.list.splice(saved.list.indexOf(saved.rule),1,...(rule ? [structuredClone(rule)] : []));
  else if (rule && committedConfig) {
    const list = context.kind === 'checkin' ? committedConfig.users.find(u=>u.session===context.account)?.checkinSchedules
      : context.kind === 'cleanup' ? (committedConfig.plugins ||= {zeroSpeakers:[]}).zeroSpeakers
      : (committedConfig.automations[({message:'schedules',forward:'forwardPins',packet:'redPackets'})[context.kind]] ||= []);
    list?.push(structuredClone(rule));
  }
  if (rule) savedRuleSettings.set(context.key,ruleSignature(rule));else savedRuleSettings.delete(context.key);
  if (context.kind === 'cleanup') {
    if (rule) savedCleanupRules.set(context.id,cleanupSignature(rule));else savedCleanupRules.delete(context.id);
  }
  if (context.kind === 'checkin' && savedCheckinSettings.has(context.account)) {
    const saved = JSON.parse(savedCheckinSettings.get(context.account));
    saved.schedules = saved.schedules.filter(([id]) => id !== context.id);
    if (rule) saved.schedules.push([rule.id,rule.enabled !== false]);
    // Preserve configured order for the existing account-status comparison.
    const order = context.list.map(item => item.id);
    saved.schedules.sort((a,b) => order.indexOf(a[0])-order.indexOf(b[0]));
    savedCheckinSettings.set(context.account,JSON.stringify(saved));
  }
}
async function saveRuleConfig(card) {
  if (savingConfig) return false;
  readEditors();
  const context = ruleContext(card);if (!context) return false;
  const snapshot = structuredClone(context.rule);
  savingConfig = true;savingRuleKey = context.key;renderRun();
  try {
    const data = await api('/api/rules',{method:'POST',body:JSON.stringify({kind:context.kind,id:context.id,account:context.account,rule:snapshot})});
    readEditors();
    const current = allRuleContexts().find(item => item.key === context.key);
    const changed = current && ruleSignature(current.rule) !== ruleSignature(snapshot);
    if (current && !changed) current.list[current.list.indexOf(current.rule)] = data.rule;
    rememberSavedRule(context,data.rule);
    automationState=data.automation;checkinSchedulerState=data.checkinScheduler;
    if (!changed) RuleCards.collapse(context.key);
    renderConfig();renderAutomationState();renderCheckinStatus();
    toast(changed ? '规则已保存，后续修改尚未保存' : '规则已保存');
    return true;
  } catch (error) {toast(error.message,true);return false;}
  finally {savingConfig=false;savingRuleKey=null;renderRun();}
}
async function deleteRuleConfig(card) {
  if (savingConfig) return;
  readEditors();const context=ruleContext(card);if (!context) return;
  if (!await UIControls.confirm({title:'删除规则',message:'确定删除此规则？已保存的规则会立即移除，历史日志仍会保留。',confirmText:'删除规则'})) return;
  if (savingConfig) return;
  savingConfig=true;renderRun();
  try {
    if (savedRuleSettings.has(context.key)) {
      const data=await api('/api/rules',{method:'DELETE',body:JSON.stringify({kind:context.kind,id:context.id,account:context.account})});
      automationState=data.automation;checkinSchedulerState=data.checkinScheduler;
    }
    readEditors();
    const current=allRuleContexts().find(item=>item.key===context.key);
    if(current)current.list.splice(current.list.indexOf(current.rule),1);
    rememberSavedRule(context,null);RuleCards.collapse(context.key);
    renderConfig();renderAutomationState();renderCheckinStatus();toast('规则已删除');
  }catch(error){toast(error.message,true);}
  finally{savingConfig=false;renderRun();}
}
document.addEventListener('click',event=>{
  const action=event.target.closest('[data-rule-save],[data-rule-logs]');if(!action)return;
  const card=action.closest('[data-rule-key]');
  if(action.hasAttribute('data-rule-save')){saveRuleConfig(card);return;}
  readEditors();const context=ruleContext(card);if(!context)return;
  openRuleLogs({id:context.id,category:({packet:'red_packet',forward:'forward',message:'message',cleanup:'plugin',checkin:'checkin'})[context.kind],title:card.querySelector('[data-rule-title]').textContent,account:context.account});
});

document.addEventListener('rulecardtoggle', () => {
  closeModeMenu();closeAutoSelect();window.UIControls?.close();
  schedulePeerLookup(0);
  if (typeof scheduleFeatureLookup === 'function') scheduleFeatureLookup(0);
});
for (const type of ['input','change']) document.addEventListener(type, event => {
  if (!config || !event.target.closest('.rule-card')) return;
  readEditors();
  const card=event.target.closest('.rule-card');
  if(type==='change' && event.target===ruleEnabledInput(card)){toggleRuleEnabled(card,event.target);return;}
  refreshRuleCards(card);
});

function renderAutomation() {
  const account = config.users[selectedAccountIndex]?.session;
  const schedules = config.automations.schedules.map((item, index) => ({ item, index })).filter(entry => entry.item.account === account);
  $('#schedule-list').innerHTML = schedules.length ? schedules.map(({ item, index }) => `
    <article class="automation-card" data-auto-kind="schedules" data-index="${index}"><div class="automation-card-head"><div class="automation-card-symbol">${lineIcon('clock')}</div><div><strong>${escapeHtml(item.name?.trim() || `定时消息 ${index + 1}`)}</strong><small>${item.repeat === 'once' ? '指定时间发送一次' : '每天定时发送'}</small></div><div class="automation-card-actions"><label class="auto-switch"><input type="checkbox" data-field="enabled" ${item.enabled !== false ? 'checked' : ''}><i></i>启用</label><button class="delete-btn" data-delete="schedule" data-index="${index}">删除</button></div></div>
    <div class="auto-field-grid"><label class="auto-field wide"><span>规则名称</span><input data-field="name" value="${escapeHtml(item.name || '')}" maxlength="80" placeholder="例如 每日群组问候（可选）"></label><div class="auto-field"><span>发送频率</span>${autoSelect('schedules', index, 'repeat', item.repeat === 'once' ? '发送一次' : '每天发送')}</div>${scheduleTimeFields(item, 'message')}${peerField('target', '目标群组 / 频道', item.target)}<label class="auto-field wide"><span>消息内容</span><textarea data-field="message" maxlength="4000" placeholder="输入要定时发送的消息">${escapeHtml(item.message || '')}</textarea><small>仅发送纯文本；一次性任务过期超过 5 分钟后不会补发。</small></label></div></article>`).join('') : '<div class="automation-empty">当前账号还没有定时消息。添加规则后，保存即可启用。</div>';
  renderPlannedTimes();
  refreshRuleCards();
  schedulePeerLookup();
}

function peerField(field, label, value) {
  return `<label class="auto-field"><span>${label}</span><span class="peer-input-row"><input data-field="${field}" value="${escapeHtml(value || '')}" aria-label="${label}" placeholder="ID、@用户名 或 t.me 链接" maxlength="120"><span class="peer-name" data-peer-name hidden role="status" aria-live="polite"></span></span></label>`;
}
let peerLookupTimer = null, peerLookupRunning = false;
const peerNames = new Map();
const peerKey = (account, value) => JSON.stringify([account, value.trim().toLowerCase()]);
const peerLookupVisible = () => !document.hidden && currentView === 'accounts' && selectedAccountIndex !== null && accountSection === 'messages';
function peerFields() { return [...document.querySelectorAll('#schedule-list .peer-input-row input')]; }
function paintPeerNames() {
  const account = config?.users[selectedAccountIndex]?.session;
  for (const input of peerFields()) {
    const value = input.value.trim(), badge = input.parentElement.querySelector('[data-peer-name]');
    const entry = peerNames.get(peerKey(account, value));
    badge.hidden = !value;
    badge.className = `peer-name ${entry?.status === 'ok' ? 'resolved' : entry?.status === 'error' ? 'unavailable' : 'loading'}`;
    badge.textContent = entry?.status === 'ok' ? entry.title : entry?.message || (config?.users[selectedAccountIndex]?.sessionReady ? '等待查询…' : '请先登录此账号');
    badge.title = entry?.status === 'ok' ? `${entry.type === 'channel' ? '频道' : '群组'}：${entry.title} · ID ${entry.id}` : entry?.message || '使用当前账号查询会话名称';
  }
  refreshRuleCards();
}
function schedulePeerLookup(delay = 250) {
  clearTimeout(peerLookupTimer);
  if (!peerLookupVisible()) return;
  paintPeerNames();
  peerLookupTimer = setTimeout(resolvePeerNames, delay);
}
async function resolvePeerNames() {
  if (peerLookupRunning || !peerLookupVisible()) return;
  const account = config?.users[selectedAccountIndex]?.session;
  if (!account || !config?.users[selectedAccountIndex]?.sessionReady) return;
  const peers = [...new Set(peerFields().filter(input => !input.closest('[inert]')).map(input => input.value.trim()).filter(Boolean))].filter(value => {
    const entry = peerNames.get(peerKey(account, value));
    return !entry || entry.expires <= Date.now();
  }).slice(0, 4);
  if (!peers.length) return;
  peerLookupRunning = true;
  for (const value of peers) peerNames.set(peerKey(account, value), {status:'loading', message:'查询中…', expires:0});
  paintPeerNames();
  try {
    const data = await api('/api/accounts/chats/resolve', {method:'POST', body:JSON.stringify({account, peers})});
    for (const value of peers) {
      const result = data.results?.find(item => item.value === value);
      peerNames.set(peerKey(account, value), result?.status === 'ok' ? {...result, expires:Date.now()+600000} : {status:'error', message:result?.message || '暂时无法获取名称', expires:Date.now()+30000});
    }
  } catch (error) {
    for (const value of peers) peerNames.set(peerKey(account, value), {status:'error', message:error.message, expires:Date.now()+10000});
  } finally {
    peerLookupRunning = false;
    while (peerNames.size > 400) peerNames.delete(peerNames.keys().next().value);
    schedulePeerLookup();
  }
}
for (const type of ['input','paste','change','focusout']) document.addEventListener(type, event => {
  if (event.target.matches('#schedule-list .peer-input-row input')) schedulePeerLookup(type === 'input' ? 250 : 0);
});

function closeAutoSelect() {
  const menu = $('#auto-select-menu');
  if (menu) { menu.removeAttribute('id'); typeof UIControls !== 'undefined' ? UIControls.dismiss(menu, () => menu.remove()) : menu.remove(); }
  if (openAutoSelect) {
    document.querySelector(`[data-auto-select="${openAutoSelect.kind}"][data-index="${openAutoSelect.index}"][data-field="${openAutoSelect.field}"]`)?.setAttribute('aria-expanded', 'false');
  }
  openAutoSelect = null;
}

function openAutoDropdown(trigger) {
  closeAutoSelect();
  closeModeMenu();
  const kind = trigger.dataset.autoSelect;
  const index = Number(trigger.dataset.index);
  const field = trigger.dataset.field;
  const options = field === 'repeat' ? [{ value:'daily', label:'每天发送' }, { value:'once', label:'发送一次' }] : config.users.map(user => ({ value:user.session, label:accountLabel(user.session) }));
  if (!options.length) { toast('请先添加账号并保存', true); return; }
  const rect = trigger.getBoundingClientRect();
  const width = Math.max(rect.width, 180);
  const menu = document.createElement('div');
  menu.id = 'auto-select-menu';
  menu.className = 'auto-select-menu';
  menu.dataset.anchorTop = rect.top;
  menu.dataset.anchorLeft = rect.left;
  menu.setAttribute('role', 'listbox');
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  menu.style.width = `${width}px`;
  menu.style.top = `${rect.bottom + 6 + Math.min(options.length * 37 + 12, 220) > window.innerHeight ? Math.max(8, rect.top - Math.min(options.length * 37 + 12, 220) - 6) : rect.bottom + 6}px`;
  const current = config.automations[kind][index][field];
  menu.innerHTML = options.map(option => `<button type="button" role="option" data-auto-option="${escapeHtml(option.value)}" aria-selected="${current === option.value}">${escapeHtml(option.label)}</button>`).join('');
  document.body.append(menu);
  trigger.setAttribute('aria-expanded', 'true');
  openAutoSelect = { kind, index, field };
  menu.querySelector('[aria-selected="true"]')?.focus({preventScroll:true});
}

function chooseAutoOption(value) {
  if (!openAutoSelect) return;
  const { kind, index, field } = openAutoSelect;
  readEditors();
  config.automations[kind][index][field] = value;
  if (field === 'repeat') { config.automations[kind][index].time = ''; if (value === 'once') config.automations[kind][index].timeMode = 'fixed'; }
  closeAutoSelect();
  renderAutomation();
  document.querySelector(`[data-auto-select="${kind}"][data-index="${index}"][data-field="${field}"]`)?.focus();
}

function renderAutomationState() {
  if (!automationState) return;
  if (typeof renderFeatureStatus === 'function') renderFeatureStatus();
  const names = { idle:'未启用', starting:'正在启动', running:'运行中', paused:'已暂停', failed:'运行失败', unavailable:'环境未就绪' };
  $('#automation-title').textContent = names[automationState.status] || automationState.status;
  $('#automation-detail').textContent = automationState.message || '';
  $('#automation-since').textContent = automationState.startedAt ? `启动于 ${formatDate(automationState.startedAt)}` : '—';
  $('#automation-indicator').className = `run-indicator ${automationState.status === 'running' ? 'running' : automationState.status === 'failed' ? 'failed' : ''}`;
  const lines = automationState.lines || [];
  $('#automation-log-lines').innerHTML = lines.length ? lines.slice(-20).reverse().map(item => `<div class="automation-log-row ${item.level === 'error' ? 'error' : ''}"><time>${new Date(item.time).toLocaleString('zh-CN',{hour12:false})}</time><span>${escapeHtml(item.message)}</span></div>`).join('') : '<div class="automation-empty">暂无运行记录</div>';
}

function closeModeMenu() {
  const menu = $('#mode-menu');
  if (menu) { menu.removeAttribute('id'); typeof UIControls !== 'undefined' ? UIControls.dismiss(menu, () => menu.remove()) : menu.remove(); }
  if (openModeIndex !== null) {
    const trigger = document.querySelector(`[data-mode-trigger="${openModeIndex}"]`);
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
  openModeIndex = null;
}

function openModeMenu(key) {
  closeModeMenu();
  const trigger = document.querySelector(`[data-mode-trigger="${key}"]`);
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const width = Math.max(rect.width, 184);
  const top = rect.bottom + 7 + 116 > window.innerHeight ? rect.top - 116 - 7 : rect.bottom + 7;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const menu = document.createElement('div');
  menu.id = 'mode-menu';
  menu.className = 'mode-menu';
  menu.dataset.anchorTop = rect.top;
  menu.dataset.anchorLeft = rect.left;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', '签到方式');
  menu.style.cssText = `top:${top}px;left:${left}px;width:${width}px`;
  const [accountIndex, botIndex] = key.split(':').map(Number);
  const current = config.users[accountIndex].bots[botIndex].mode;
  menu.innerHTML = `<button type="button" role="option" aria-selected="${current === 'button'}" data-mode-option="button"><span class="menu-option-icon">↖</span><span><strong>点击按钮</strong><small>发送 /start 后点击签到</small></span><span class="selected-mark">✓</span></button><button type="button" role="option" aria-selected="${current === 'command'}" data-mode-option="command"><span class="menu-option-icon">⌘</span><span><strong>发送命令</strong><small>向 Bot 发送指定命令</small></span><span class="selected-mark">✓</span></button>`;
  document.body.append(menu);
  trigger.setAttribute('aria-expanded', 'true');
  openModeIndex = key;
  menu.querySelector('[aria-selected="true"]').focus({preventScroll:true});
}

function chooseMode(mode) {
  if (openModeIndex === null) return;
  const key = openModeIndex;
  const [accountIndex, botIndex] = key.split(':').map(Number);
  config.users[accountIndex].bots[botIndex].mode = mode;
  const trigger = document.querySelector(`[data-mode-trigger="${key}"]`);
  trigger.querySelector('.mode-icon').textContent = mode === 'command' ? '⌘' : '↖';
  trigger.querySelector('.mode-label').textContent = mode === 'command' ? '发送命令' : '点击按钮';
  trigger.closest('tr').querySelector('[data-field="command"]').disabled = mode === 'button';
  closeModeMenu();
  trigger.focus();
}

function readEditors() {
  if (typeof readFeatureEditors === 'function') readFeatureEditors();
  config.telegram ||= {};
  config.telegram.useSystem = true;
  config.useSystemAI = true;
  config.systemProviderId=$('#system-provider-choice').value;
  $$('#account-editor .account-card').forEach(card => {
    const item = config.users[Number(card.dataset.index)];
    if (!item) return; // Discard stale editors after deleting an account.
    const previousSession = item.session;
    item.useGlobalCredentials = card.querySelector('[data-use-global]').checked;
    card.querySelectorAll('.account-fields [data-field]').forEach(input => { item[input.dataset.field] = input.value; });
    if (item.session !== previousSession) {
      for (const kind of ['schedules', 'forwards', 'forwardPins', 'redPackets']) (config.automations[kind] || []).forEach(rule => { if (rule.account === previousSession) rule.account = item.session; });
      (config.plugins?.zeroSpeakers || []).forEach(rule=>{if(rule.account===previousSession)rule.account=item.session;});
    }
  });
  if (typeof readCheckinEditors === 'function') readCheckinEditors();
  $$('.automation-card[data-auto-kind]').forEach(card => {
    const item = config.automations[card.dataset.autoKind][Number(card.dataset.index)];
    card.querySelectorAll('input[data-field],textarea[data-field],select[data-field]').forEach(input => { item[input.dataset.field] = input.type === 'checkbox' ? input.checked : input.value; });
  });
}

// Project only the active editor onto the last server snapshot. Unsaved fields
// from hidden editors must never be submitted by another page's Save button.
function prepareSave() {
  const payload = structuredClone(committedConfig);
  const checkin = currentView === 'features';
  const messages = currentView === 'accounts' && selectedAccountIndex !== null && accountSection === 'messages';
  const account = currentView === 'accounts' && !messages;
  const selected = config.users[checkin ? checkinAccountIndex : selectedAccountIndex];
  const details = ['name','session','proxyId','apiId','apiHash','clearApiHash','useGlobalCredentials'];
  const signing = ['bots','checkinSchedules','botSource','dialogFolder','checkinRetry'];
  const savedFields = new Map();
  const sourceUsers = [];
  const sessions = new Map();
  if (currentView === 'ai') {
    payload.systemProviderId = config.systemProviderId;
    payload.useSystemAI = true;
  } else {
    payload.users = [];
    for (const draft of config.users) {
      const existing = committedConfig.users.find(u=>u.sourceIndex===draft.sourceIndex && draft.sourceIndex>=0);
      const editAccount = account && (!selected || draft===selected);
      if (!existing && !editAccount && draft!==selected) continue;
      const fields = [...(editAccount || !existing ? details : []), ...(checkin && draft===selected ? signing : [])];
      const item = existing ? structuredClone(existing) : {sourceIndex:-1,bots:[],checkinSchedules:[],dialogFolder:''};
      for (const field of fields) item[field] = structuredClone(draft[field]);
      sessions.set(existing?.session ?? draft.session,item.session);
      savedFields.set(draft,fields); sourceUsers.push(draft); payload.users.push(item);
    }
    for (const list of [...Object.values(payload.automations),payload.plugins?.zeroSpeakers]) {
      if (!Array.isArray(list)) continue;
      for (let i=list.length-1;i>=0;i--) {
        if (!sessions.has(list[i].account)) list.splice(i,1);
        else list[i].account=sessions.get(list[i].account);
      }
    }
    if (messages) {
      const target = payload.users[sourceUsers.indexOf(selected)];
      if (selected.session !== target.session) throw Error('请先保存账号资料中的 Session 修改');
      const drafts = config.automations.schedules.filter(r=>r.account===selected.session);
      const saved = payload.automations.schedules;
      const byId = new Map(drafts.map(r=>[r.id,r]));
      payload.automations.schedules = saved.map(r=>byId.get(r.id) || r).concat(drafts.filter(r=>!saved.some(old=>old.id===r.id)));
    }
  }
  return {payload, apply(server) {
    committedConfig = structuredClone(server);
    rememberSavedCheckinSettings(committedConfig);
    config.system = server.system;
    if (!account && !messages && !checkin) config.systemProviderId = server.systemProviderId;
    for (const [i,draft] of sourceUsers.entries()) {
      const result = server.users[i];
      for (const key of [...savedFields.get(draft),'sourceIndex','sessionReady','sessionStatus','profile','hasApiHash','discoveredBots']) {
        if (key in result) draft[key]=result[key]; else delete draft[key];
      }
    }
    if (messages) {
      const normalized = new Map(server.automations.schedules.map(r=>[r.id,r]));
      config.automations.schedules = config.automations.schedules.map(r=>r.account===selected.session ? normalized.get(r.id) || r : r);
    }
  }};
}

function removeAccountDraft(index, saved) {
  const draft = config.users[index];
  // A rule may have an unsaved change of owner. Remove saved dependencies
  // by ID, and discard new rules belonging to the deleted draft.
  for (const [section,fields] of [['automations',['schedules','forwards','forwardPins','redPackets']],['plugins',['zeroSpeakers']]]) {
    for (const field of fields) {
      if (!config[section]?.[field]) continue;
      const owners = new Map((committedConfig[section]?.[field] || []).map(rule=>[rule.id,rule.account]));
      config[section][field] = config[section][field].filter(rule=>{
        if (saved && owners.get(rule.id)===saved.session) return false;
        if (rule.account===draft.session && !config.users.some(u=>u!==draft && u.session===draft.session)) {
          if (!owners.has(rule.id)) return false;
          rule.account=owners.get(rule.id);
        }
        return true;
      });
    }
  }
  config.users.splice(index,1);
  if (saved) for (const u of config.users) if (u.sourceIndex>saved.sourceIndex) u.sourceIndex--;
  if (checkinAccountIndex===index) checkinAccountIndex=null;
  else if (checkinAccountIndex>index) checkinAccountIndex--;
  selectedAccountIndex=null;
  $('#breadcrumb').textContent='账号管理';
}

async function deleteConfigItem(button) {
  if (savingConfig) return;
  readEditors();
  const bot = button.dataset.delete === 'bot';
  const index = Number(bot ? button.dataset.accountIndex : button.dataset.index);
  const user = config.users[index], row = Number(button.dataset.index);
  if (!user || (bot && !user.bots[row])) return;
  // Sorting changes only DOM order. The original source indexes still identify
  // saved rows even when the name or Session is being edited.
  const owner = user.sourceIndex>=0 ? committedConfig.users[user.sourceIndex] : null;
  const saved = bot ? owner?.bots[row] : owner;
  const label = bot ? 'Bot' : '账号';
  const name = bot ? saved?.name || user.bots[row].name || '未命名 Bot' : owner?.session || user.session || user.name || '未命名账号';
  const last = bot && saved && owner.bots.length===1 && !owner.dialogFolder;
  const detail = !saved ? '仅移除这条未保存的草稿。' : bot
    ? '同时删除该 Bot 的备注和独立定时。' + (last && (owner.checkinSchedules || []).some(s=>s.enabled!==false) ? '这是最后一个 Bot，账号签到计划将停用并保留。' : '')
    : '将同时移除该账号的 Bot、签到计划、定时消息和全部关联插件规则。保留本地 Session 和历史日志。';
  if (!await UIControls.confirm({title:'删除'+label,message:'确定删除「'+name+'」？'+detail,confirmText:'确认删除'})) return;
  if (savingConfig || config.users[index]!==user || !button.isConnected) return;
  const pane = $('.view.active');
  savingConfig=true;
  pane.inert=true;
  try {
    let data;
    if (saved) {
      const body={kind:bot?'bot':'account',account:owner.session,sourceIndex:owner.sourceIndex,bot:bot?saved.name:undefined};
      data=await api('/api/config',{method:'DELETE',body:JSON.stringify(body)});
    }
    if (bot) {
      user.bots.splice(row,1);
      if (last) {
        const ids = new Set((owner.checkinSchedules || []).map(rule=>rule.id));
        for (const rule of user.checkinSchedules || []) if (ids.has(rule.id)) rule.enabled=false;
      }
    } else removeAccountDraft(index,owner);
    if (data) {
      committedConfig=data.config;
      rememberSavedCheckinSettings(committedConfig);
      automationState=data.automation;
      checkinSchedulerState=data.checkinScheduler;
    }
    renderConfig();
    renderAutomationState();
    toast(saved ? label+' 已删除' : '已移除草稿');
  } catch (error) {toast(error.message,true);}
  finally {pane.inert=false;savingConfig=false;renderRun();}
}

async function saveConfig() {
  if (savingConfig) return;
  savingConfig = true;
  readEditors();
  $$('.save-btn').forEach(button => { button.disabled = true; });
  try {
    const save = prepareSave();
    const editingPane = $('.view.active');
    editingPane.inert = true;
    let data;
    try { data = await api('/api/config', { method:'POST', body:JSON.stringify(save.payload) }); }
    finally { editingPane.inert = false; }
    save.apply(data.config);
    automationState = data.automation;
    checkinSchedulerState = data.checkinScheduler;
    RuleCards.collapseAll();
    renderConfig();
    renderAutomationState();
    renderCheckinStatus();
    toast(currentView === 'features' ? '配置已保存' : '配置已保存，下次运行时生效');
    return true;
  } catch (error) { toast(error.message, true); return false; }
  finally {
    savingConfig = false;
    $$('.save-btn').forEach(button => { button.disabled = runBusy() || (typeof loginState !== 'undefined' && loginState?.active); });
    renderRun();
  }
}

async function startRun(account = null) {
  if (runBusy(account)) return;
  startingAccounts.add(account || '*');
  startingRun = true;
  renderRun();
  toast('正在准备签到…');
  try {
    const data = await api('/api/run', { method:'POST', body:JSON.stringify(account ? { account } : {}) });
    currentRun = data.run;
    activeRunRecords.push(data.run);
    for (const session of data.run.accounts || (account ? [account] : config.users.map(user => user.session))) busyRunAccounts.add(session);
    openRunLog(data.run);
    toast(account ? `${account} 的签到任务已启动` : '签到任务已启动');
    await poll();
  } catch (error) { toast(error.message, true); }
  finally { startingAccounts.delete(account || '*'); startingRun = startingAccounts.size > 0; renderRun(); }
}

function renderRun() {
  if (!currentRun) return;
  const summary = CheckinResults.summarize(currentRun,currentRun.account);
  const cleanupBusy = typeof cleanupRuns !== 'undefined' && cleanupRuns.some(run=>['running','stopping'].includes(run.state));
  $('#stat-status').textContent = runBusy() ? `${busyRunAccounts.size || startingAccounts.size} 个账号${cleanupBusy ? '任务运行中' : '签到中'}` : summary.label || statusText[summary.state] || summary.state;
  $('#stat-last').textContent = currentRun.startedAt ? `启动于 ${formatDate(currentRun.startedAt)}` : '尚无运行记录';
  const loggingIn = (typeof loginState !== 'undefined' && loginState?.active) || (typeof profileStarting !== 'undefined' && profileStarting);
  renderRuleActions();
  const checkinUser = typeof checkinAccountIndex !== 'undefined' ? config?.users[checkinAccountIndex] : null;
  $('#checkin-run').disabled = !checkinUser?.sessionReady || runBusy(checkinUser?.session) || loggingIn || savingConfig;
  $('#checkin-run-all').disabled = !config?.users.length || runBusy() || loggingIn || savingConfig;
  $$('.save-btn,#restart-automation,[data-login-account],[data-profile-account]').forEach(button => {
    button.disabled = runBusy() || loggingIn || (button.classList.contains('save-btn') && savingConfig) || (button.dataset.profileAccount !== undefined && !config?.users[Number(button.dataset.profileAccount)]?.sessionReady);
  });
  const lines = currentRun.lines || [];
  if (typeof refreshRunLogs === 'function') refreshRunLogs();
  const latest = $('#latest-activity');
  if (lines.length) latest.className = 'latest-lines', latest.innerHTML = lines.slice(-5).reverse().map(line => `<div class="latest-line"><time>${new Date(line.time).toLocaleTimeString('zh-CN',{hour12:false})}</time><span>${escapeHtml(line.text)}</span></div>`).join('');
}

async function poll() {
  if (pollPending) return;
  pollPending = true;
  try {
    const epoch = stateEpoch;
    const data = await api('/api/state?config=0', {headers:{'X-State-Version':stateVersion}});
    if (epoch !== stateEpoch) return;
    if (data.unchanged) {
      // History has its own cursor and can change independently of the run.
      if (typeof refreshRunLogs === 'function') refreshRunLogs();
    } else {
      receiveRunState(data);
      automationState = data.automation;
      checkinSchedulerState = data.checkinScheduler;
      pythonVersion = data.python;
      if (typeof renderWebUser === 'function' && data.user) renderWebUser(data.user);
      renderRun();
      renderAutomationState();
      renderCheckinStatus();
      stateVersion = data.stateVersion || 'initial';
    }
    window.refreshDashboard?.(false, true);
    const connection = $('.connection');
    if (connection) { connection.classList.remove('offline'); connection.title = '服务连接正常'; }
    const connectionLabel = $('#connection-label');
    if (connectionLabel && connectionLabel.textContent !== '服务已连接') connectionLabel.textContent = '服务已连接';
  } catch (error) {
    const connection = $('.connection');
    if (connection) { connection.classList.add('offline'); connection.title = '无法连接服务，正在重试'; }
    const connectionLabel = $('#connection-label');
    if (connectionLabel && connectionLabel.textContent !== '正在重连') connectionLabel.textContent = '正在重连';
    console.error(error);
  } finally { pollPending = false; }
}

document.addEventListener('click', event => {
  const checkinLink = event.target.closest('[data-open-checkin]');
  if (checkinLink) { openCheckinFeature(); return; }
  const accountLink = event.target.closest('[data-open-account]');
  if (accountLink) { openAccount(Number(accountLink.dataset.openAccount), accountLink.dataset.section || 'settings'); return; }
  const sectionLink = event.target.closest('#account-tabs [data-account-section]');
  if (sectionLink) { readEditors(); showAccountSection(sectionLink.dataset.accountSection); return; }
  const autoOption = event.target.closest('[data-auto-option]');
  if (autoOption) { chooseAutoOption(autoOption.dataset.autoOption); return; }
  const autoTrigger = event.target.closest('[data-auto-select]');
  if (autoTrigger) {
    const isOpen = openAutoSelect && openAutoSelect.kind === autoTrigger.dataset.autoSelect && openAutoSelect.index === Number(autoTrigger.dataset.index) && openAutoSelect.field === autoTrigger.dataset.field;
    isOpen ? closeAutoSelect() : openAutoDropdown(autoTrigger);
    return;
  }
  if (!event.target.closest('#auto-select-menu')) closeAutoSelect();
  const option = event.target.closest('[data-mode-option]');
  if (option) { chooseMode(option.dataset.modeOption); return; }
  const trigger = event.target.closest('[data-mode-trigger]');
  if (trigger) { const key = trigger.dataset.modeTrigger; openModeIndex === key ? closeModeMenu() : openModeMenu(key); return; }
  if (!event.target.closest('#mode-menu')) closeModeMenu();
  const nav = event.target.closest('[data-view],[data-go]');
  if (nav) { navigate(nav.dataset.view || nav.dataset.go); return; }
  const del = event.target.closest('[data-delete]');
  if (del) {
    if (['schedule','checkin'].includes(del.dataset.delete)) {deleteRuleConfig(del.closest('[data-rule-key]'));return;}
    deleteConfigItem(del);
    return;
  }
  const addBot = event.target.closest('[data-add-bot]');
  if (addBot) {
    readEditors();
    const index = Number(addBot.dataset.addBot);
    config.users[index].bots.push({ name:'', mode:'button', command:'/sign', note:'' });
    renderConfig();
    document.querySelector(`#checkin-config-editor .account-bot-table tr:last-child input`)?.focus();
  }
  const addCheckin = event.target.closest('[data-add-checkin]');
  if (addCheckin) {
    readEditors();
    const index = Number(addCheckin.dataset.addCheckin);
    config.users[index].checkinSchedules ||= [];
    const rule = { id:crypto.randomUUID(), enabled:true, repeat:'daily', time:'09:00' };
    config.users[index].checkinSchedules.push(rule);
    RuleCards.open(`checkin:${config.users[index].session}:${rule.id}`);
    renderConfig();
    document.querySelector(`#checkin-config-editor .checkin-rule:last-child input[data-field="time"]`)?.focus();
  }
  const repeatButton = event.target.closest('[data-checkin-repeat]');
  if (repeatButton) {
    readEditors();
    const accountIndex = Number(repeatButton.dataset.accountIndex);
    const index = Number(repeatButton.dataset.index);
    const rule = config.users[accountIndex].checkinSchedules[index];
    if (rule.repeat !== repeatButton.dataset.checkinRepeat) {
      rule.repeat = repeatButton.dataset.checkinRepeat;
      rule.time = rule.repeat === 'daily' ? '09:00' : '';
      if (rule.repeat === 'once') rule.timeMode = 'fixed';
      renderConfig();
      document.querySelector(`#checkin-config-editor .checkin-rule[data-checkin-index="${index}"] input[data-field="time"]`)?.focus();
    }
  }
});
document.addEventListener('change', event => {
  if (event.target.matches('[data-checkin-retry]')) {
    readEditors();
    const card = event.target.closest('.checkin-retry-settings');
    const unlimited = card.querySelector('[data-checkin-retry="mode"]').value === 'until_success';
    card.querySelector('[data-retry-count-field]').hidden = unlimited;
    card.querySelector('[data-retry-unlimited-note]').hidden = !unlimited;
    renderCheckinStatus();
    return;
  }
  if (event.target.matches('[data-bot-source]')) { readEditors(); renderConfig(); queueMicrotask(() => document.querySelector('[data-bot-source] + .ui-select-trigger')?.focus()); return; }
  if (event.target.matches('[data-bot-schedule-enabled]')) {
    const input = event.target.closest('tr').querySelector('[data-bot-schedule-time]');
    input.disabled = !event.target.checked;
    if (typeof UIControls !== 'undefined') UIControls.refresh();
    readEditors();
    renderCheckinStatus();
    return;
  }
  if (event.target.matches('.checkin-rule [data-field="enabled"]')) {
    readEditors();
    renderCheckinStatus();
    return;
  }
  if (!event.target.matches('[data-time-mode]')) return;
  readEditors();
  const row = event.target.closest('.checkin-rule,.automation-card');
  const rule = event.target.dataset.timeMode === 'checkin'
    ? config.users[Number(row.closest('[data-checkin-account]').dataset.checkinAccount)].checkinSchedules[Number(row.dataset.checkinIndex)]
    : config.automations.schedules[Number(row.dataset.index)];
  rule.rangeStart ||= '09:00:00'; rule.rangeEnd ||= '10:30:00';
  renderConfig();
});
document.addEventListener('click', async event => {
  const refresh = event.target.closest('[data-refresh-discovery]');
  const reset = event.target.closest('[data-reset-discovery]');
  if (!refresh && !reset) return;
  const index = Number(refresh?.dataset.refreshDiscovery ?? reset.dataset.accountIndex);
  const user = config.users[index];
  if (!user) return;
  readEditors();
  try {
    if (reset) {
      const accepted = typeof UIControls !== 'undefined' ? await UIControls.confirm({title:'重新识别签到方式', message:`下次运行将重新探测 ${reset.dataset.resetDiscovery} 的签到按钮和命令。`, confirmText:'重新识别'}) : confirm('下次运行重新识别此 Bot？');
      if (!accepted) return;
      const data = await api('/api/accounts/bots/discovery/reset', {method:'POST',body:JSON.stringify({account:user.session,bot:reset.dataset.resetDiscovery})});
      user.discoveredBots = data.records;
      toast('已清除该 Bot 的识别记录，下次运行重新识别');
    } else {
      const data = await api('/api/state');
      user.discoveredBots = data.config.users.find(saved => saved.session === user.session)?.discoveredBots || [];
    }
    renderConfig();
  } catch (error) { toast(error.message, true); }
});
document.addEventListener('keydown', event => {
  const autoTrigger = event.target.closest('[data-auto-select]');
  if (autoTrigger && ['Enter',' ','ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    openAutoDropdown(autoTrigger);
    return;
  }
  if (openAutoSelect && event.key === 'Escape') {
    event.preventDefault();
    const { kind, index, field } = openAutoSelect;
    closeAutoSelect();
    document.querySelector(`[data-auto-select="${kind}"][data-index="${index}"][data-field="${field}"]`)?.focus();
    return;
  }
  if (openAutoSelect && event.target.closest('#auto-select-menu') && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const options = $$('#auto-select-menu [data-auto-option]');
    const step = event.key === 'ArrowDown' ? 1 : -1;
    options[(options.indexOf(event.target) + step + options.length) % options.length].focus();
    return;
  }
  const trigger = event.target.closest('[data-mode-trigger]');
  if (trigger && ['Enter',' ','ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    openModeMenu(trigger.dataset.modeTrigger);
    return;
  }
  if (openModeIndex === null) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    const key = openModeIndex;
    closeModeMenu();
    document.querySelector(`[data-mode-trigger="${key}"]`)?.focus();
  } else if (event.target.closest('#mode-menu') && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const options = $$('#mode-menu [data-mode-option]');
    const step = event.key === 'ArrowDown' ? 1 : -1;
    options[(options.indexOf(event.target) + step + options.length) % options.length].focus();
  }
});
window.addEventListener('scroll', () => {
  // A queued scroll event can arrive just after opening a menu; close only if its anchor moved.
  const menus = [
    ['#mode-menu',openModeIndex === null ? null : document.querySelector(`[data-mode-trigger="${openModeIndex}"]`),closeModeMenu],
    ['#auto-select-menu',openAutoSelect ? document.querySelector(`[data-auto-select="${openAutoSelect.kind}"][data-index="${openAutoSelect.index}"][data-field="${openAutoSelect.field}"]`) : null,closeAutoSelect]
  ];
  for (const [selector,trigger,close] of menus) {
    const menu = $(selector);if (!menu) continue;
    const rect = trigger?.getBoundingClientRect();
    if (!rect || Math.abs(rect.top-Number(menu.dataset.anchorTop)) > 1 || Math.abs(rect.left-Number(menu.dataset.anchorLeft)) > 1) close();
  }
}, true);
window.addEventListener('resize', () => { closeModeMenu(); closeAutoSelect(); });
$('#add-account').addEventListener('click', () => { readEditors(); config.users.push({ sourceIndex:-1, name:'', session:'', apiId:'', apiHash:'', hasApiHash:false, sessionReady:false, dialogFolder:'', bots:[], checkinSchedules:[] }); openAccount(config.users.length - 1); $('#account-editor .account-fields input')?.focus(); });
$('#account-back').addEventListener('click', () => navigate('accounts'));
$('#add-schedule').addEventListener('click', () => { readEditors(); const rule = { id:crypto.randomUUID(), name:'', enabled:true, account:config.users[selectedAccountIndex]?.session || '', target:'', repeat:'daily', time:'09:00', message:'' }; config.automations.schedules.push(rule); RuleCards.open(`message:${rule.id}`); renderAutomation(); $('#schedule-list article:last-child input[data-field="name"]')?.focus(); });
$('#restart-automation').addEventListener('click', async () => {
  try { const data = await api('/api/automation/restart', { method:'POST', body:'{}' }); automationState = data.automation; renderAutomationState(); toast('自动化已重新启动'); }
  catch (error) { toast(error.message, true); }
});
$$('.save-btn').forEach(button => button.addEventListener('click', saveConfig));
$('#today').textContent = new Date().toLocaleDateString('zh-CN', { year:'numeric', month:'long', day:'numeric', weekday:'long', timeZone:'Asia/Shanghai' });

(async () => {
  try {
    const data = await api('/api/state');
    config = data.config;
    committedConfig = structuredClone(config);
    configVersion = data.configVersion;
    await SortableLists.load();
    rememberSavedCheckinSettings();
    receiveRunState(data);
    automationState = data.automation;
    checkinSchedulerState = data.checkinScheduler;
    pythonVersion = data.python;
    if (typeof renderWebUser === 'function' && data.user) renderWebUser(data.user);
    renderConfig();
    renderRun();
    renderAutomationState();
    restoreLocationRoute();
    if (!pythonVersion) toast('未检测到 Python，配置可编辑，运行需安装 Python 环境', true);
    let idleTicks = 0;
    const statePollTimer = setInterval(() => {
      if (document.hidden) return;
      const interactive = runBusy() || currentView !== 'overview' || document.querySelector('dialog[open]');
      if (interactive || idleTicks++ % 5 === 0) poll();
    }, 2000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) poll();
      schedulePeerLookup();
    });
    window.addEventListener('pagehide', () => clearInterval(statePollTimer), { once: true });
  } catch (error) { toast(`加载失败：${error.message}`, true); }
})();
