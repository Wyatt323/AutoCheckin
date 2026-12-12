(() => {
  let loading=false,initialized=false;
  const errors=$('#notification-error');
  function renderStatus(settings) {
    $('#notification-deliveries').innerHTML=settings.deliveries.map(item=>'<tr><td data-label="时间 · 北京时间" class="record-time">'+escapeHtml(formatDate(item.finishedAt || item.createdAt))+'</td><td data-label="账号 / 类型">'+escapeHtml(({test:'测试通知',health_alert:'健康异常告警',health_recovery:'健康恢复通知'})[item.kind] || config?.users.find(user=>user.session===item.account)?.name || item.account || '定时签到')+'</td><td data-label="发送状态"><span class="status-badge '+(item.state==='sent' ? 'status-success' : item.state==='failed' ? 'status-danger' : ['pending','sending'].includes(item.state) ? 'status-warning' : 'status-neutral')+'">'+escapeHtml(({pending:'等待发送',sending:'发送中',sent:'已发送',failed:'发送失败',cancelled:'已取消'})[item.state] || item.state)+'</span></td><td data-label="说明">'+escapeHtml(item.error || (item.state==='sent' ? '已推送到 Telegram' : '尝试 '+item.attempts+' 次'))+(item.canRetry ? ` <button type="button" class="text-link" data-resend="${escapeHtml(item.id)}">重新发送</button>` : '')+'</td></tr>').join('') || '<tr class="table-empty-row"><td colspan="4">尚无通知记录。</td></tr>';
  }
  $('#notification-deliveries').addEventListener('click',async event=>{
    const button=event.target.closest('[data-resend]');if(!button)return;
    button.disabled=true;
    try {const {notifications}=await api('/api/notifications/retry',{method:'POST',body:JSON.stringify({id:button.dataset.resend})});renderStatus(notifications);toast('已加入重发队列');}
    catch(e){toast(e.message,true);button.disabled=false;}
  });
  window.loadNotificationSettings=async()=>{
    if(loading)return;loading=true;
    try {
      const {notifications}=await api('/api/notifications');renderStatus(notifications);
      if(!initialized) {
        $('#notification-enabled').checked=notifications.enabled;
        $('#notification-chat').value=notifications.chatId || '';
        $('#notification-token').placeholder=notifications.hasToken ? '已保存 · 留空保持不变' : '从 @BotFather 获取';
        initialized=true;
      }
    }catch(e){errors.hidden=false;errors.textContent=e.message;}
    finally{loading=false;}
  };
  async function save() {
    const {notifications}=await api('/api/notifications',{method:'PUT',body:JSON.stringify({enabled:$('#notification-enabled').checked,botToken:$('#notification-token').value.trim(),chatId:$('#notification-chat').value.trim()})});
    $('#notification-token').value='';$('#notification-token').placeholder=notifications.hasToken ? '已保存 · 留空保持不变' : '从 @BotFather 获取';renderStatus(notifications);
  }
  $('#notification-form').addEventListener('submit',async event=>{
    event.preventDefault();const button=event.target.querySelector('[type="submit"]');button.disabled=true;errors.hidden=true;
    try {await save();toast('通知设置已保存');}catch(e){errors.hidden=false;errors.textContent=e.message;}finally{button.disabled=false;}
  });
  $('#notification-test').addEventListener('click',async event=>{
    const button=event.currentTarget;button.disabled=true;errors.hidden=true;
    try {await save();const {notifications}=await api('/api/notifications/test',{method:'POST',body:'{}'});renderStatus(notifications);toast('测试通知已加入发送队列，请查看发送状态');}
    catch(e){errors.hidden=false;errors.textContent=e.message;}finally{button.disabled=false;}
  });
  $('#notification-refresh').addEventListener('click',loadNotificationSettings);
  const timer=setInterval(()=>{if(currentView==='notifications' && !document.hidden)loadNotificationSettings();},3000);
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
})();
