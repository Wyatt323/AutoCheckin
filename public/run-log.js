// Filters use log timestamps in Beijing time, independent of browser timezone.
const LogResults = typeof module !== 'undefined' ? require('../checkin_results') : CheckinResults;
function beijingParts(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const text = new Date(date.getTime() + 28800000).toISOString();
  return { date: text.slice(0, 10), time: text.slice(11, 19) };
}
function presentRunLogRecord(record) {
  // Telethon writes this warning to stderr; it does not establish worker failure.
  // Classify only its standalone packet notice, preserving stored events and runtime signals.
  const match = record.category === 'red_packet' && record.state === 'failed' && record.lines?.length === 1 && record.lines[0].stream === 'stderr'
    && /^(\[[^\r\n]+\]\s*)自动化进程错误[：:]\s*(Server closed the connection: \d+ bytes read on a total of \d+ expected bytes)$/.exec(record.lines[0].text);
  if (!match) return record;
  return { ...record, state:'warning', lines:[{ ...record.lines[0], stream:'warning',
    text:`${match[1]}⚠️ Telegram 连接中断，等待恢复\n原始提示：${match[2]}` }] };
}
function filterRunLogs(records, filter, accounts = []) {
  const rows = [];
  const start = filter.start && (filter.start.length === 5 ? `${filter.start}:00` : filter.start);
  const end = filter.end && (filter.end.length === 5 ? `${filter.end}:59` : filter.end);
  if (start && end && start > end) return rows;
  for (const record of records) {
    const run = presentRunLogRecord(record);
    const summaries = new Map();
    const category = run.category || 'checkin';
    if (filter.category && category !== filter.category) continue;
    if (filter.ruleId && run.ruleId !== filter.ruleId) continue;
    if (filter.account === '__all__' && run.account) continue;
    for (const line of run.lines || []) {
      const account = line.account || run.account;
      if (!summaries.has(account)) summaries.set(account, category === 'checkin' ? LogResults.summarize(run,account) : {state:run.state});
      const summary = summaries.get(account), state = summary.state;
      if (filter.account && filter.account !== '__all__' && account !== filter.account) continue;
      if (filter.status && state !== filter.status) continue;
      const parts = beijingParts(line.time);
      if (!parts || (filter.date && parts.date !== filter.date) || (start && parts.time < start) || (end && parts.time > end)) continue;
      let botResult = category === 'checkin' ? LogResults.resultForLine(line,run) : null;
      if (botResult && !botResult.note) {
        const note = accounts.find(item=>item.session===account)?.bots?.find(item=>LogResults.key(item.name)===LogResults.key(botResult.bot))?.note;
        if (note) botResult = {...botResult,note};
      }
      rows.push({ ...line, text:botResult ? LogResults.resultLine(botResult) : line.text, botResult, runId: run.id, account, state, summary, trigger: run.trigger, category, bot:run.bot });
    }
  }
  return rows.sort((a,b) => Date.parse(a.time) - Date.parse(b.time));
}
function runLogGroupsHtml(rows, accountLabel) {
  const groups = new Map(), categories = {checkin:'定时任务',message:'定时消息',forward:'监听转发',plugin:'功能插件',red_packet:'抢红包'};
  for (const row of rows) {
    const key = JSON.stringify([row.runId,row.account,row.category]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(lines=>{
    const first=lines[0], summary=first.summary, counts=summary?.counts;
    const label=summary?.label || statusText[first.state] || first.state;
    const stats=counts?.total ? `共 ${counts.total} 个 · 成功 ${counts.success} · 超时 ${counts.timeout} · 失败 ${counts.failed}${counts.unknown ? ` · 待确认 ${counts.unknown}` : ''}${counts.skipped ? ` · 跳过 ${counts.skipped}` : ''}` : '';
    const trigger=first.category==='forward' ? '自动转发' : first.category==='red_packet' ? '自动领取' : first.trigger==='scheduled' ? '定时' : '手动';
    return `<section class="log-run-group"><header class="log-run-heading"><div><b>${escapeHtml(accountLabel(first))}</b><span>${categories[first.category] || first.category} · ${trigger}${first.bot ? ' · '+escapeHtml(first.bot) : ''}</span></div><strong class="log-run-state ${escapeHtml(first.state)}">${escapeHtml(label)}</strong>${stats ? `<small>${escapeHtml(stats)}</small>` : ''}</header>${lines.map(line=>{const parts=beijingParts(line.time);return `<div class="log-line ${escapeHtml(line.botResult && ['success','already'].includes(line.botResult.status) ? 'success' : line.stream)}"><time>${parts ? parts.date+' '+parts.time : '—'}</time><span>${escapeHtml(line.text)}</span></div>`;}).join('')}</section>`;
  }).join('');
}
if (typeof module !== 'undefined') module.exports = { beijingParts, filterRunLogs };
if (typeof document !== 'undefined') {
  let cursor = '', pageIndex = 0, exportRows = [];
  const pageSize = 200, outputCache = new WeakMap();
  let runRecords = [], modalRunId = null, polling = false, logScope = null, logRuleScope = null, lastQuery = null;
  const categories = {checkin:'定时任务', message:'定时消息', forward:'监听转发',plugin:'功能插件',red_packet:'抢红包'};
  const dialog = document.createElement('dialog');
  dialog.id = 'run-log-dialog';
  dialog.setAttribute('aria-labelledby', 'run-log-title');
  dialog.innerHTML = '<div class="run-modal-head"><h2 id="run-log-title">本次执行日志</h2><button id="run-log-close" class="outline-btn" type="button" aria-label="关闭执行日志">关闭</button></div><p id="run-log-target"></p><p id="run-log-status" role="status" aria-live="polite"></p><div id="run-log-output" class="log-console"></div><div class="run-modal-foot"><small>关闭窗口不会停止任务；日志按北京时间显示。</small><button id="run-log-stop" class="danger-btn" type="button">停止本次任务</button></div><p id="run-log-error" role="alert"></p>';
  document.body.append(dialog);
  const historyContent = $('#log-history-content');
  const historyHome = historyContent.parentElement;
  const accountDialog = document.createElement('dialog');
  accountDialog.id = 'account-log-dialog';
  accountDialog.setAttribute('aria-labelledby', 'log-page-title');
  accountDialog.innerHTML = '<div class="account-log-toolbar"><span class="kicker">ACCOUNT ACTIVITY</span><button id="account-log-close" class="outline-btn" type="button" aria-label="关闭账号日志" autofocus>关闭</button></div>';
  document.body.append(accountDialog);
  const filters = document.createElement('form');
  filters.id = 'log-filters'; filters.className = 'log-filters';
  filters.innerHTML = `<label>日志分类<select id="log-filter-category"><option value="">全部分类</option>${Object.entries(categories).map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label><label>账号<select id="log-filter-account"><option value="">所有账号</option><option value="__all__">全部账号（批量执行）</option></select></label><label>日期 · 北京时间<input id="log-filter-date" type="date"></label><label>开始时间<input id="log-filter-start" type="time" step="1"></label><label>结束时间<input id="log-filter-end" type="time" step="1"></label><label>运行状态<select id="log-filter-status"><option value="">所有状态</option>${Object.entries(statusText).map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label><div class="log-filter-actions"><button class="primary-btn" type="submit">筛选</button><button class="outline-btn" type="reset">重置筛选</button></div><small id="log-scope-hint">定时任务包含账号与 Bot 签到（含手动执行）；按每条日志的北京时间筛选。</small>`;
  const tools = document.createElement('div');
  tools.className = 'log-tools';
  tools.innerHTML = `<input type="search" aria-label="搜索日志" placeholder="搜索账号或日志内容" id="log-search"><button type="button" class="outline-btn" id="log-older">更早</button><span id="log-page"></span><button type="button" class="outline-btn" id="log-newer">更新</button><button type="button" class="outline-btn" id="log-export">导出 TXT</button>`;
  $('#log-console').before(filters,tools);
  $('#log-search').addEventListener('input',()=>{pageIndex=0;renderHistory();});
  $('#log-older').onclick=()=>{pageIndex++;renderHistory();};
  $('#log-newer').onclick=()=>{pageIndex--;renderHistory();};
  $('#log-export').onclick=()=>{
    const text=exportRows.map(row=>{const t=beijingParts(row.time);return `${t.date} ${t.time}  ${labelFor(row)}  ${categories[row.category]}  ${row.text}`;}).join('\n');
    const link=document.createElement('a'); link.download='AutoCheckin-logs.txt';
    link.href=URL.createObjectURL(new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'}));
    link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  filters.addEventListener('reset',()=>{pageIndex=0;$('#log-search').value='';});
  filters.addEventListener('submit', event => { event.preventDefault(); renderHistory(); refreshRunLogs(); });
  filters.addEventListener('input', ()=>{pageIndex=0;renderHistory();});
  filters.addEventListener('change', renderHistory);
  filters.addEventListener('reset', () => { setTimeout(() => { $('#log-filter-account').value = logScope || ''; $('#log-filter-category').value = logRuleScope?.category || ''; renderHistory(); if (typeof UIControls !== 'undefined') UIControls.refresh(); }, 0); });
  window.setRunLogScope = (account, rule = null) => {
    logScope = account || null;
    logRuleScope = rule;
    filters.reset();
    updateAccounts();
    const select = $('#log-filter-account');
    select.value = logScope || '';
    select.disabled = Boolean(logScope);
    const category = $('#log-filter-category');
    category.value = rule?.category || '';category.disabled = Boolean(rule);
    const user = config?.users.find(user => user.session === logScope);
    $('#log-page-title').textContent = rule ? `${rule.title} · 规则日志` : logScope ? `${user?.name || logScope} · 运行日志` : '运行日志';
    $('#log-page-description').textContent = rule ? '仅显示此规则的运行记录，自动更新；其他规则的日志不会显示在这里。' : logScope ? '仅显示当前账号的签到、消息、转发与功能插件运行记录。' : '查看全部账号的签到、消息、转发与功能插件运行记录。';
    accountDialog.querySelector('.kicker').textContent = rule ? 'RULE ACTIVITY' : 'ACCOUNT ACTIVITY';
    $('#log-scope-hint').textContent = rule?.category === 'checkin' ? '只显示此签到计划的调度记录。旧版未记录规则标识的日志及手动签到请到运行日志查看。' : rule ? '按规则标识筛选所有保留记录；时间以北京时间显示。' : '定时任务包含账号与 Bot 签到（含手动执行）；按每条日志的北京时间筛选。';
    $('#log-back').hidden = !logScope || accountDialog.contains(historyContent);
    $('#log-error').hidden = true;
    // Drop the previous account's result immediately; revision alone is not a scope identity.
    runRecords = []; cursor = ''; lastQuery = null;
    renderHistory();
    if (typeof UIControls !== 'undefined') UIControls.refresh();
  };
  window.openAccountLogs = account => {
    if (typeof UIControls !== 'undefined') UIControls.close();
    accountDialog.append(historyContent);
    setRunLogScope(account);
    if (typeof UIControls !== 'undefined') UIControls.refresh();
    accountDialog.showModal();
    refreshRunLogs();
  };
  window.openRuleLogs = rule => {
    if (typeof UIControls !== 'undefined') UIControls.close();
    accountDialog.append(historyContent);
    setRunLogScope(rule.account, rule);
    if (typeof UIControls !== 'undefined') UIControls.refresh();
    if (!accountDialog.open || accountDialog.classList.contains('ui-dialog-closing')) accountDialog.showModal();
    refreshRunLogs();
  };
  const closeAccountLogs = () => {
    if (typeof UIControls !== 'undefined') UIControls.close();
    accountDialog.close();
  };
  $('#account-log-close').addEventListener('click', closeAccountLogs);
  accountDialog.addEventListener('cancel', event => { event.preventDefault(); closeAccountLogs(); });
  accountDialog.addEventListener('close', () => {
    if (accountDialog.open) return; // Ignore a queued close event after an immediate reopen.
    historyHome.append(historyContent);
    setRunLogScope(null);
    refreshRunLogs();
  });
  $('#log-back').addEventListener('click', () => {
    const index = config?.users.findIndex(user => user.session === logScope);
    if (index >= 0) openAccount(index); else navigate('accounts');
  });
  function labelFor(run) {
    if (!run.account) return '全部账号（批量执行）';
    const user = config?.users.find(user => user.session === run.account);
    return (user ? `${user.name} (${run.account})` : run.account) + (run.bot ? ` · ${run.bot}` : '');
  }
  function lineHtml(line) {
    const parts = beijingParts(line.time);
    return `<div class="log-line ${escapeHtml(line.stream)}"><time>${parts ? parts.time : '—'}</time><span>${escapeHtml(line.text)}</span></div>`;
  }
  function setOutput(element, html) {
    if (outputCache.get(element) === html) return;
    outputCache.set(element,html);
    if (element.innerHTML === html) return;
    const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    element.innerHTML = html;
    if (bottom) element.scrollTop = element.scrollHeight;
  }
  function updateAccounts() {
    const select = $('#log-filter-account');
    const accounts = [...new Set([logScope, ...runRecords.flatMap(run => [run.account, ...run.lines.map(line => line.account)]), ...(config?.users || []).map(user => user.session)].filter(Boolean))].sort();
    // Append only missing options: polling must not replace focused filter controls.
    for (const account of accounts) {
      if ([...select.options].some(option => option.value === account)) continue;
      const option = document.createElement('option'); option.value = account;
      option.textContent = labelFor({ account }); select.append(option);
    }
  }
  function renderHistory() {
    const filter = { date: $('#log-filter-date').value, start: $('#log-filter-start').value, end: $('#log-filter-end').value, account: logScope || $('#log-filter-account').value, status: $('#log-filter-status').value, category:logRuleScope?.category || $('#log-filter-category').value,ruleId:logRuleScope?.id };
    const needle=$('#log-search').value.trim().toLowerCase();
    const rows = filterRunLogs(runRecords, filter, config?.users || []).filter(row=>!needle || `${labelFor(row)} ${row.text}`.toLowerCase().includes(needle));
    exportRows=rows;
    const pages = Math.max(1,Math.ceil(rows.length/pageSize));
    pageIndex=Math.max(0,Math.min(pages-1,pageIndex));
    $('#log-older').disabled=pageIndex>=pages-1; $('#log-newer').disabled=pageIndex===0;
    $('#log-export').disabled=!rows.length;
    $('#log-page').textContent=`${pageIndex+1} / ${pages}`;
    const end=rows.length-pageIndex*pageSize;
    const pageRows=rows.slice(Math.max(0,end-pageSize),end);
    $('#log-count').textContent = `${rows.length} 行 · ${new Set(rows.map(row => row.runId)).size} 条记录`;
    const invalid = filter.start && filter.end && filter.start > filter.end;
    setOutput($('#log-console'), rows.length ? runLogGroupsHtml(pageRows, row=>labelFor({...row,bot:null})) : `<div class="log-empty">${invalid ? '开始时间不能晚于结束时间。' : lastQuery === null ? '正在加载日志…' : '没有符合筛选条件的日志。'}</div>`);
  }
  function renderModal() {
    if (!dialog.open) return;
    const run = runRecords.find(run => run.id === modalRunId);
    if (!run) { $('#run-log-status').textContent = '此记录已超出保留范围'; $('#run-log-stop').disabled = true; return; }
    $('#run-log-target').textContent = `${labelFor(run)}${run.category==='plugin' ? ' · '+run.name+' · '+run.group : ''} · ${run.trigger === 'scheduled' ? '定时执行' : '手动执行'} · ${formatDate(run.startedAt)}`;
    const summary = run.category==='plugin' ? {state:run.state,counts:{total:0}} : LogResults.summarize(run,run.account);
    $('#run-log-status').textContent = `${summary.label || statusText[summary.state] || summary.state}${summary.counts.total ? ` · 成功 ${summary.counts.success} / ${summary.counts.total} · 超时 ${summary.counts.timeout} · 失败 ${summary.counts.failed}` : ''}${run.finishedAt ? ` · 结束：${formatDate(run.finishedAt)}` : ''}`;
    $('#run-log-stop').disabled = run.state !== 'running';
    setOutput($('#run-log-output'), run.lines.length ? run.lines.map(line => lineHtml(line)).join('') : '<div class="log-empty">等待任务输出…</div>');
  }
  window.openRunLog = run => {
    modalRunId = run.id; cursor='';
    const index = runRecords.findIndex(record => record.id === run.id);
    if (index < 0) runRecords.push(run); else runRecords[index] = run;
    $('#run-log-error').textContent = '';
    if (!dialog.open || dialog.classList.contains('ui-dialog-closing')) dialog.showModal();
    renderModal(); refreshRunLogs();
  };
  const currentQuery = () => {
    const query = new URLSearchParams();
    if ((accountDialog.open || currentView === 'activity') && !dialog.open) {
      if (logScope) query.set('account',logScope);
      if (logRuleScope) {query.set('category',logRuleScope.category);query.set('ruleId',logRuleScope.id);}
    }
    return query.size ? `?${query}` : '';
  };
  window.refreshRunLogs = async () => {
    if (polling || (!dialog.open && !accountDialog.open && currentView !== 'activity')) return;
    polling = true;
    const query = currentQuery();
    try {
      const requestedCursor=cursor;
      const data = await api(`/api/runs${query}`,{headers:{'X-Log-Cursor':lastQuery===query && cursor ? cursor : 'initial'}});
      if (query !== currentQuery() || requestedCursor!==cursor) return;
      $('#log-error').hidden = true;
      if (data.unchanged) return;
      if (data.delta && lastQuery === query) {
        runRecords = runRecords.filter(r=>r.eventSequence ? r.eventSequence>data.first : !data.replaceRuns).concat(data.records);
      } else runRecords = data.records;
      cursor = data.cursor; lastQuery = query;
      updateAccounts(); renderHistory(); renderModal();
    } catch (error) { if (dialog.open) $('#run-log-error').textContent = `日志读取失败：${error.message}`; else { $('#log-error').hidden = false; $('#log-error').textContent = `日志读取失败：${error.message}`; } }
    finally { polling = false; if (query !== currentQuery()) refreshRunLogs(); }
  };
  $('#run-log-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close(); });
  $('#run-log-stop').addEventListener('click', async () => {
    const runId = modalRunId;
    const accepted = typeof UIControls !== 'undefined' ? await UIControls.confirm({ title:'停止本次任务', message:'确定停止本次任务？已完成的操作不会撤销，关闭日志窗口不会停止任务。', confirmText:'停止任务' }) : confirm('确定停止本次任务？');
    if (!accepted) return;
    try {
      await api('/api/stop', { method: 'POST', body: JSON.stringify({ id: runId }) });
      $('#run-log-stop').disabled = true; await poll();
    } catch (error) { $('#run-log-error').textContent = error.message; }
  });
  refreshRunLogs();
}
