const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { resolveCredentials } = require('./telegram_credentials');
const loginErrors = {
  code_expired:'验证码已过期，请取消后重新登录获取验证码',
  code_attempts:'验证码错误次数过多，请稍后重新登录',
  phone_banned:'该手机号被 Telegram 限制，无法登录',
  phone_unregistered:'该手机号尚未注册 Telegram，请先在官方客户端注册',
  phone_flood:'验证码请求过于频繁，请稍后再试',
  code_unavailable:'Telegram 暂时无法发送验证码，请稍后重试或使用扫码登录',
  code_unsupported:'此账号要求额外的登录验证，请使用 Telegram 官方客户端或扫码登录',
  password_invalid:'两步验证密码错误次数过多，请重新登录'
};

function createLoginController({ workerEnv = {}, root, dataDir, readConfig, pythonCommand, isBusy, stopAutomation, resumeAutomation, onComplete = null, spawnWorker = spawn, timeoutMs = 490000 }) {
  let worker = null, pending = false, timer = null, killTimer = null, finishing = null, nextCodeAt = 0;
  let state = { state: 'idle', active: false };
  const active = () => pending || !!worker;
  const status = () => ({ ...state, active: active() });
  function check(id) {
    if (id !== state.id) throw new Error('登录任务已变化，请刷新');
  }
  async function start(account, { profileOnly = false, method = 'qr' } = {}) {
    if (!['qr','phone'].includes(method)) throw new Error('登录方式无效');
    if (active() || isBusy()) throw new Error('有任务正在运行，请稍后登录');
    const config = readConfig();
    const users = config.telegram?.users || config.users || [];
    const user = users.find(user => (user.session || user.name) === account);
    if (!user || typeof account !== 'string' || !/^[\w.-]+$/.test(account) || ['.', '..'].includes(account)) throw new Error('账号不存在或 Session 无效');
    if (profileOnly && !fs.existsSync(path.join(dataDir, `${account}.session`))) throw new Error('请先登录 Telegram，再同步资料');
    resolveCredentials(config, user);
    const python = pythonCommand();
    if (!python) throw new Error('未找到 Python');
    pending = true;
    nextCodeAt = 0;
    state = { id: randomUUID(), account, mode: profileOnly ? 'profile' : 'login', method, state: 'starting', message: profileOnly ? '正在同步 Telegram 资料' : '正在准备登录' };
    try {
      await stopAutomation();
      if (state.state === 'cancelled' || isBusy()) throw new Error('登录已取消或服务忙碌');
      worker = spawnWorker(python.name, [...python.prefix, '-u', path.join(root, 'login_worker.py'), account, ...(profileOnly ? ['--profile-only'] : method === 'phone' ? ['--phone'] : [])], {
        cwd: root, env: { ...process.env, ...workerEnv, AUTOCHECKIN_DATA_DIR: dataDir, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
      });
      const current = worker;
      let buffer = '', finished = false;
      const finish = async () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer); clearTimeout(killTimer);
        if (!['success', 'error', 'cancelled'].includes(state.state)) state = { ...state, state: 'error', message: '登录进程已退出，请重试' };
        clearChallenge();
        if (onComplete && state.state === 'success') {
          try { await onComplete(account); }
          catch { state.state = 'error'; state.message = '读取 Telegram 资料失败，请稍后重试'; }
        }
        worker = null;
        resumeAutomation();
      };
      current.stdout.setEncoding('utf8');
      current.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 512 * 1024) { state.state = 'error'; state.message = '登录进程响应无效'; current.kill(); buffer = ''; return; }
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const line of lines) {
          if (state.state === 'cancelled') continue;
          let event; try { event = JSON.parse(line); } catch { continue; }
          if (event.type === 'QR' && typeof event.png === 'string' && event.png.length < 400000 && /^[A-Za-z0-9+/=]+$/.test(event.png)) {
            clearChallenge();
            state = { ...state, method:'qr', state: 'qr', png: event.png, expiresAt: event.expiresAt, message: '用 Telegram 手机客户端扫描二维码' };
          } else if (event.type === 'phone_required') {
            clearChallenge();
            state = { ...state, method:'phone', state:'phone_required', message:event.reason === 'phone_invalid' ? '手机号格式无效，请填写国家区号，例如 +8613812345678' : event.reason === 'send_cooldown' ? '发送过于频繁，请等待 60 秒后重试' : '输入 Telegram 手机号，包含国家区号' };
          } else if (event.type === 'code_required') {
            clearChallenge();
            const delivery = {app:'Telegram 客户端',sms:'短信',call:'电话',other:'Telegram 指定的接收方式'}[event.delivery] || 'Telegram 指定的接收方式';
            state = { ...state, method:'phone', state:'code_required', message:event.invalid ? '验证码错误，请重新输入' : `验证码已发送，请查看${delivery}` };
            if (typeof event.phoneMasked === 'string' && /^\+\d{2}•{2,11}\d{2}$/.test(event.phoneMasked)) state.phoneMasked = event.phoneMasked;
            if (Number.isInteger(event.codeLength) && event.codeLength>=3 && event.codeLength<=10) state.codeLength=event.codeLength;
          } else if (event.type === 'password_required') {
            clearChallenge();
            state = { ...state, state: 'password_required', message: event.invalid ? '密码错误，请重试' : '请输入 Telegram 两步验证密码' };
          } else if (event.type === 'success' || event.type === 'error') {
            clearChallenge();
            const wait = Number.isInteger(event.waitSeconds) && event.waitSeconds>0 ? Math.min(event.waitSeconds,86400) : 0;
            const errorMessage = event.reason==='flood_wait' && wait ? `Telegram 请求过于频繁，请等待 ${wait} 秒后重试` : Object.hasOwn(loginErrors,event.reason) ? loginErrors[event.reason] : null;
            state = { ...state, state: event.type, message: event.type === 'success' ? (profileOnly ? 'Telegram 资料已同步' : 'Telegram 登录成功') : (profileOnly ? '资料同步失败，请检查登录状态和网络后重试' : errorMessage || '登录失败或超时，请检查凭据和网络后重试') };
          }
        }
      });
      // Deliberately discard stderr; never expose Telegram URLs, hashes or passwords.
      current.stderr.resume();
      current.stdin.on('error', () => {});
      current.on('error', () => { state.state = 'error'; state.message = '无法启动登录进程'; });
      current.on('close', () => { const completion = finish(); finishing = completion; completion.finally(() => { if (finishing === completion) finishing = null; }); });
      timer = setTimeout(() => { state.state = 'error'; state.message = profileOnly ? '资料同步超时，请重试' : '登录超时，请重试'; terminate(); }, profileOnly ? Math.min(timeoutMs, 90000) : timeoutMs);
      timer.unref?.();
    } catch (error) {
      if (state.state !== 'cancelled') state = { ...state, state: 'error', message: '无法启动登录，请重试' };
      throw error;
    } finally { pending = false; if (!worker) resumeAutomation(); }
    return status();
  }
  function terminate() {
    if (!worker) return;
    const current = worker;
    current.kill('SIGTERM');
    killTimer = setTimeout(() => { if (worker === current) current.kill('SIGKILL'); }, 3000);
    killTimer.unref?.();
  }
  function clearChallenge() {
    for (const key of ['png','expiresAt','phoneMasked','codeLength']) delete state[key];
  }
  function writeInput(id, allowed, input, next, message) {
    check(id);
    if (!worker || !allowed.includes(state.state) || !worker.stdin.writable) throw new Error('登录步骤已变化，请刷新后重试');
    clearChallenge();
    state.state=next; state.message=message;
    worker.stdin.write(JSON.stringify(input)+'\n');
    return status();
  }
  function method(id, value) {
    check(id);
    if (!['qr','phone'].includes(value)) throw new Error('登录方式无效');
    if ((value==='qr' && state.state==='qr') || (value==='phone' && state.state==='phone_required')) return status();
    const result=writeInput(id,['qr','phone_required','code_required'],{method:value},'switching','正在切换登录方式');
    state.method=value;
    return {...result,method:value};
  }
  function phone(id, value) {
    if (typeof value !== 'string' || value.length>40) throw new Error('请输入包含国家区号的手机号');
    const phone=value.replace(/[\s()-]/g,'');
    if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new Error('手机号须包含国家区号，例如 +8613812345678');
    if (Date.now()<nextCodeAt) throw new Error(`请等待 ${Math.ceil((nextCodeAt-Date.now())/1000)} 秒后再获取验证码`);
    const result=writeInput(id,['phone_required'],{phone},'sending_code','正在请求 Telegram 验证码');
    nextCodeAt=Date.now()+60000;
    return result;
  }
  function code(id, value) {
    if (typeof value !== 'string' || !/^[0-9]{3,10}$/.test(value)) throw new Error('验证码须为 3–10 位数字');
    return writeInput(id,['code_required'],{code:value},'verifying_code','正在验证登录验证码');
  }
  function password(id, password) {
    check(id);
    if (!worker || state.state !== 'password_required') throw new Error('当前不需要密码');
    if (typeof password !== 'string' || !password.length || password.length > 256) throw new Error('密码长度须为 1–256 字符');
    worker.stdin.write(JSON.stringify({ password }) + '\n');
    state.state = 'verifying'; state.message = '正在验证密码';
    return status();
  }
  function cancel(id) {
    check(id);
    if (active()) {
      state.state = 'cancelled'; state.message = '登录已取消'; clearChallenge();
      terminate();
    }
    return status();
  }
  async function shutdown() {
    if (finishing) { await finishing; return; }
    if (!active()) return;
    cancel(state.id);
    if (worker) await new Promise(resolve => worker.once('close', resolve));
    if (finishing) await finishing;
  }
  return { start, status, active, method, phone, code, password, cancel, shutdown };
}
module.exports = { createLoginController };
