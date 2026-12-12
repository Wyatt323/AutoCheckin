'use strict';
const crypto = require('node:crypto');

// Server-only password, fixed-length comparison, opaque bounded sessions.
function createAdminAuth({ password = process.env.ADMIN_PASSWORD, ttlMs = 12 * 60 * 60 * 1000, now = Date.now, maxSessions = 256, maxIps = 2048, totpSecret = process.env.ADMIN_TOTP_SECRET || '' } = {}) {
  const configured = typeof password === 'string' && password.length > 0;
  const digest = value => crypto.createHash('sha256').update(value).digest();
  const expected = digest(configured ? password : crypto.randomBytes(32));
  const sessions = new Map(), failures = new Map();
  const secret = totpSecret.replace(/\s/g,'').toUpperCase();
  if (secret && !/^[A-Z2-7]{32}$/.test(secret)) throw Error('ADMIN_TOTP_SECRET 须为 32 位 Base32 密钥');
  const bits = Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g)||[]).map(byte=>parseInt(byte,2)));
  let lastCounter = -1;
  function validCode(code) {
    if (!secret) return true;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    const step = Math.floor(now()/30000);
    for (const n of [step,step-1,step+1]) {
      if (n <= lastCounter) continue;
      const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(n));
      const mac = crypto.createHmac('sha1',key).update(counter).digest();
      const expectedCode = String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6,'0');
      if (crypto.timingSafeEqual(Buffer.from(code),Buffer.from(expectedCode))) { lastCounter=n;return true; }
    }
    return false;
  }
  const windowMs = 15 * 60 * 1000;
  function cleanup() {
    const time = now();
    for (const [key, expires] of sessions) if (expires <= time) sessions.delete(key);
    for (const [key, entry] of failures) if (entry.until <= time) failures.delete(key);
  }
  function token(req) {
    const matches = (req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith('ac_session='));
    return matches.length === 1 ? matches[0].slice(11) : '';
  }
  function authenticated(req) {
    cleanup();
    return configured && sessions.has(token(req));
  }
  function cookie(value, secure, age) {
    return `ac_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
  }
  function login(req, input, secure) {
    cleanup();
    if (!configured) return { status: 503, error: '管理员密码尚未配置，请设置 ADMIN_PASSWORD 后重启服务。' };
    // Never trust X-Forwarded-For: remoteAddress is the trusted peer (proxy uses a shared limit).
    const ip = req.socket.remoteAddress || 'unknown';
    if ((failures.get(ip)?.count || 0) >= 10) return { status: 429, error: '尝试次数过多，请 15 分钟后重试。' };
    const value = typeof input.password === 'string' && input.password.length <= 4096 ? input.password : '';
    if (!value || !crypto.timingSafeEqual(digest(value), expected) || !validCode(input.code)) {
      if (!failures.has(ip) && failures.size >= maxIps) return { status: 429, error: '尝试次数过多，请稍后重试。' };
      const entry = failures.get(ip) || { count: 0, until: now() + windowMs };
      entry.count++; failures.set(ip, entry);
      return { status: 401, error: secret ? '登录信息或动态验证码不正确。' : '管理密码不正确，请重试。' };
    }
    failures.delete(ip);
    sessions.delete(token(req));
    if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
    const valueToken = crypto.randomBytes(32).toString('base64url');
    sessions.set(valueToken, now() + ttlMs);
    return { status: 200, cookie: cookie(valueToken, secure, Math.floor(ttlMs / 1000)) };
  }
  function logout(req, secure) {
    sessions.delete(token(req));
    return cookie('', secure, 0);
  }
  function sessionInfo(req,revoke) {
    const current=token(req);
    if (!authenticated(req)) return [];
    if (revoke) for (const id of sessions.keys()) if (id!==current) sessions.delete(id);
    return Array.from(sessions,([id,expires])=>({current:id===current,expires}));
  }
  return { configured, authenticated, login, logout, sessionInfo, mfa:Boolean(secret) };
}
function requestSecurity(req, { publicHost = '127.0.0.1', port = 8765, strictPublicHost = false, trustProxy = false } = {}) {
  // Accept any valid request authority by default, including Docker port mappings.
  // Never use Forwarded / X-Forwarded-Host: they must not redefine the CSRF target.
  const host = req.headers.host;
  if (typeof host !== 'string' || !/^(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9._-]+)(?::[0-9]+)?$/.test(host)) return { error: '访问地址不被允许' };
  if (strictPublicHost && host !== `${publicHost}:${port}`) return { error: '访问地址不被允许' };
  // Explicit deployment-wide opt-in: the proxy must overwrite this header and
  // direct access to the upstream must be controlled by the operator.
  const secure = !!req.socket.encrypted || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
  let expectedOrigin;
  try { expectedOrigin = new URL(`${secure ? 'https' : 'http'}://${host}`).origin; }
  catch { return { error: '访问地址不被允许' }; }
  if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== expectedOrigin) return { error: '跨站请求被拒绝' };
  return { secure };
}
module.exports = { createAdminAuth, requestSecurity };
