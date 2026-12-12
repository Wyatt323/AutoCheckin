// Login inputs stay in the form/request only, never in config or browser storage.
let loginState = null;
let dismissedLoginId = null;
let refreshedLoginId = null;
let refreshingLoginId = null;
let profileStarting = false;
const attemptedProfiles = new Set();
const manualProfiles = new Set();
let profileErrorId = null;
let loginSubmitting = false;
const loginDialog = document.createElement('dialog');
loginDialog.id = 'login-dialog';
loginDialog.setAttribute('aria-labelledby', 'login-title');
loginDialog.innerHTML = `<h2 id="login-title">Telegram 登录</h2><p id="login-account"></p>
  <div id="login-methods" class="login-methods" role="group" aria-label="Telegram 登录方式"><button type="button" data-login-method="qr" aria-pressed="true">扫码登录</button><button type="button" data-login-method="phone" aria-pressed="false">手机号登录</button></div>
  <p id="login-status" role="status" aria-live="polite"></p>
  <img id="login-qr" alt="Telegram 登录二维码" width="260" height="260" hidden>
  <p id="login-qr-help">手机 Telegram → 设置 → 设备 → 连接桌面设备。二维码仅用于此账号登录，请勿分享。</p>
  <form id="login-phone-form" class="login-entry-form" hidden><label for="login-phone">Telegram 手机号</label><input id="login-phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="40" placeholder="例如 +8613812345678" aria-describedby="login-phone-help" required><small id="login-phone-help">请包含 + 和国家区号。验证码接收方式由 Telegram 决定，可能发送至已登录的 Telegram 客户端。</small><button type="submit" class="primary-btn">获取验证码</button></form>
  <form id="login-code-form" class="login-entry-form" hidden><label for="login-code">登录验证码<span id="login-code-destination"></span></label><input id="login-code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{3,10}" minlength="3" maxlength="10" placeholder="输入验证码" required><small>请输入 Telegram 发来的验证码；开启两步验证的账号还需验证密码。</small><div class="login-code-actions"><button type="button" id="login-change-phone" class="outline-btn">更换手机号</button><button type="submit" class="primary-btn">验证并登录</button></div></form>
  <form id="login-password-form" class="login-entry-form" hidden><label for="login-password">两步验证密码</label><input id="login-password" type="password" maxlength="256" autocomplete="off" required><button type="submit" class="primary-btn">验证密码</button></form>
  <button id="login-cancel" type="button" class="outline-btn">取消登录</button>`;
document.body.append(loginDialog);
function renderLogin(state) {
  const previous = loginState;
  loginState = state;
  if (previous?.id !== state.id || previous?.method !== state.method || ['success','error','cancelled'].includes(state.state)) clearLoginInputs();
  $$('.save-btn,#restart-automation,[data-login-account],[data-profile-account]').forEach(button => {
    button.disabled = state.active || runBusy() || (button.classList.contains('save-btn') && typeof savingConfig !== 'undefined' && savingConfig) || (button.dataset.profileAccount !== undefined && !config?.users[Number(button.dataset.profileAccount)]?.sessionReady);
    if (button.dataset.profileAccount !== undefined) {
      const syncing = state.active && state.mode === 'profile' && config?.users[Number(button.dataset.profileAccount)]?.session === state.account;
      const label = button.querySelector('span');
      if (label) label.textContent = syncing ? '同步中' : '同步资料';
      else button.textContent = syncing ? '↻ 正在同步' : '↻ 同步 TG 资料';
    }
  });
  renderRun();
  if (state.state === 'idle' || dismissedLoginId === state.id) return;
  if ((!loginDialog.open || loginDialog.classList?.contains('ui-dialog-closing')) && state.active && state.mode !== 'profile') loginDialog.showModal();
  $('#login-account').textContent = state.account || '';
  $('#login-status').textContent = state.message || '正在准备登录';
  $('#login-methods').hidden = state.mode === 'profile';
  $$('[data-login-method]').forEach(button => {
    button.setAttribute('aria-pressed',String((state.method || 'qr') === button.dataset.loginMethod));
    button.disabled=loginSubmitting || (state.active && !['qr','phone_required','code_required'].includes(state.state));
  });
  const image = $('#login-qr');
  image.hidden = state.state !== 'qr' || !state.png;
  if (!image.hidden) image.src = `data:image/png;base64,${state.png}`;
  else image.removeAttribute('src');
  $('#login-qr-help').hidden = state.state !== 'qr';
  $('#login-phone-form').hidden = state.state !== 'phone_required';
  $('#login-code-form').hidden = state.state !== 'code_required';
  $('#login-code-destination').textContent = state.phoneMasked ? ` · ${state.phoneMasked}` : '';
  $('#login-code').placeholder = state.codeLength ? `输入 ${state.codeLength} 位验证码` : '输入验证码';
  $('#login-password-form').hidden = state.state !== 'password_required';
  $$('#login-dialog form input,#login-dialog form button').forEach(input=>{input.disabled=loginSubmitting || !state.active;});
  const focusInput={phone_required:'#login-phone',code_required:'#login-code',password_required:'#login-password'}[state.state];
  if (focusInput && (previous?.state !== state.state || previous?.id !== state.id)) $(focusInput).focus();
  $('#login-cancel').textContent = state.active ? '取消登录' : '关闭';
  if ((state.state === 'success' || state.state === 'error') && !state.active && refreshedLoginId !== state.id && refreshingLoginId !== state.id && config) {
    const completedId = state.id;
    refreshingLoginId = completedId;
    api('/api/state').then(data => {
      if (loginState?.id !== completedId) return;
      readEditors(); // Preserve unsaved settings while updating read-only Telegram data.
      config.users.forEach(user => {
        const saved = data.config.users.find(saved => saved.session === user.session);
        user.sessionReady = saved?.sessionReady || false;
        user.sessionStatus = saved?.sessionStatus;
        user.profile = saved?.profile || null;
      });
      renderConfig();
      refreshedLoginId = completedId;
      if (loginState?.id === completedId && loginState.state === 'success' && !loginState.active) {
        dismissedLoginId = completedId;
        clearLoginInputs();
        $('#login-qr').removeAttribute('src');
        loginDialog.close();
        if (state.mode !== 'profile' || manualProfiles.has(state.id)) toast(state.mode === 'profile' ? 'Telegram 头像与资料已同步' : 'Telegram 登录成功');
        manualProfiles.delete(state.id);
      }
    }).catch(error => toast(error.message, true)).finally(() => { if (refreshingLoginId === completedId) refreshingLoginId = null; });
  }
  if (state.mode === 'profile' && state.state === 'error' && !state.active && profileErrorId !== state.id) {
    profileErrorId = state.id;
    if (manualProfiles.delete(state.id)) toast(state.message || 'Telegram 资料同步失败', true);
  }
}
async function syncAccountProfile(user, manual = false) {
  if (profileStarting || loginState?.active || savingConfig || runBusy()) return;
  if (user.sourceIndex < 0 || !user.sessionReady) { if (manual) toast('请先保存账号并登录 Telegram', true); return; }
  profileStarting = true;
  renderRun();
  attemptedProfiles.add(user.session);
  try {
    const state = (await api('/api/accounts/profile/refresh', { method:'POST', body:JSON.stringify({ account:user.session }) })).login;
    if (manual) manualProfiles.add(state.id);
    renderLogin(state);
  } catch (error) { if (manual) toast(error.message, true); }
  finally { profileStarting = false; renderRun(); }
}
function queueAccountProfiles() {
  if (typeof currentView === 'undefined' || currentView !== 'accounts' || refreshingLoginId || profileStarting || loginState?.active || savingConfig) return;
  const user = config?.users.find(user => user.sourceIndex >= 0 && user.sessionReady && !user.profile && !attemptedProfiles.has(user.session));
  if (user) syncAccountProfile(user);
}
let pollingLogin = false, lastLoginPoll = 0;
async function pollLogin() {
  if (document.hidden || pollingLogin) return;
  if (!loginState?.active && !loginDialog.open && Date.now()-lastLoginPoll < 15000) { queueAccountProfiles(); return; }
  const previous = loginState;
  pollingLogin = true;
  try {
    const {login} = await api('/api/login/status');
    if (loginState === previous && !loginSubmitting) { renderLogin(login); lastLoginPoll = Date.now(); }
    queueAccountProfiles();
  }
  catch (error) { if (loginDialog.open) $('#login-status').textContent = `状态读取失败：${error.message}`; }
  finally { pollingLogin = false; }
}
document.addEventListener('click', async event => {
  const profileButton = event.target.closest('[data-profile-account]');
  if (profileButton) {
    const user = config?.users[Number(profileButton.dataset.profileAccount)];
    if (user) await syncAccountProfile(user, true);
    return;
  }
  const button = event.target.closest('[data-login-account]');
  if (!button) return;
  const user = config?.users[Number(button.dataset.loginAccount)];
  if (!user) return;
  if (user.sourceIndex < 0) { toast('请先保存账号名称和 Session，再登录', true); return; }
  button.disabled = true;
  try { dismissedLoginId = null; renderLogin((await api('/api/login/start', { method:'POST', body:JSON.stringify({ account:user.session }) })).login); }
  catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});
function clearLoginInputs() {
  for (const selector of ['#login-phone','#login-code','#login-password']) $(selector).value='';
}
async function submitLogin(url, payload) {
  if (loginSubmitting) return;
  loginSubmitting=true;
  renderLogin(loginState);
  try { renderLogin((await api(url,{method:'POST',body:JSON.stringify(payload)})).login); }
  catch(error) { toast(error.message,true); }
  finally {loginSubmitting=false;renderLogin(loginState);}
}
async function changeLoginMethod(method) {
  if (loginSubmitting || !loginState?.account) return;
  if (loginState.active && method===(loginState.method || 'qr') && ['qr','phone_required'].includes(loginState.state)) return;
  clearLoginInputs();
  if (loginState.active) await submitLogin('/api/login/method',{id:loginState.id,method});
  else {dismissedLoginId=null;await submitLogin('/api/login/start',{account:loginState.account,method});}
}
$$('[data-login-method]').forEach(button=>button.addEventListener('click',()=>changeLoginMethod(button.dataset.loginMethod)));
$('#login-change-phone').addEventListener('click',()=>changeLoginMethod('phone'));
$('#login-phone-form').addEventListener('submit',async event=>{
  event.preventDefault();
  await submitLogin('/api/login/phone',{id:loginState.id,phone:$('#login-phone').value});
});
$('#login-code-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const code=$('#login-code').value.trim();
  $('#login-code').value='';
  await submitLogin('/api/login/code',{id:loginState.id,code});
});
$('#login-password-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#login-password');
  const password=input.value;
  input.value = '';
  await submitLogin('/api/login/password',{id:loginState.id,password});
});
async function closeLogin() {
  try {
    if (loginState?.active) renderLogin((await api('/api/login/cancel', { method:'POST', body:JSON.stringify({ id:loginState.id }) })).login);
    dismissedLoginId = loginState?.id;
    clearLoginInputs();
    $('#login-qr').removeAttribute('src');
    loginDialog.close();
  } catch (error) { toast(error.message, true); }
}
$('#login-cancel').addEventListener('click', closeLogin);
loginDialog.addEventListener('cancel', event => { event.preventDefault(); closeLogin(); });
pollLogin();
const loginPollTimer = setInterval(pollLogin, 1000);
window.addEventListener('pagehide', () => clearInterval(loginPollTimer), { once: true });
