'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { createAdminAuth } = require('./admin_auth');
const scrypt = promisify(crypto.scrypt);
const DEFAULT_PASSWORD = 'a123456';

async function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash:(await scrypt(password, salt, 64)).toString('hex') };
}
async function matches(password, record) {
  if (typeof password !== 'string' || password.length > 4096) return false;
  const hash = Buffer.from((await passwordHash(password, record.salt)).hash, 'hex');
  const expected = Buffer.from(record.hash, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}
const publicUser = user => ({id:user.id, username:user.username, role:'user', mustChangePassword:user.mustChangePassword, temporaryUntil:user.temporaryUntil, createdAt:user.createdAt});

async function createUserAuth({dataDir, store = null, password = process.env.ADMIN_PASSWORD, adminUsername = process.env.ADMIN_USERNAME || 'admin', now = Date.now} = {}) {
  const admin = createAdminAuth({password, now});
  const adminFile = path.join(dataDir,'.admin-profile.json');
  const adminProfile = store ? store.read('admin-profile') : fs.existsSync(adminFile) ? JSON.parse(fs.readFileSync(adminFile,'utf8')) : null;
  const administrator = {id:'admin', username:adminProfile?.username || adminUsername, role:'admin', mustChangePassword:false};
  const file = path.join(dataDir, '.web-users.json');
  let users = store ? structuredClone(store.read('web-users') || []) : fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : [];
  if (!Array.isArray(users)) throw new Error('网页用户数据格式错误');
  if (users.some(user=>!user || !/^[a-f0-9-]{36}$/.test(user.id) || typeof user.username !== 'string' || (!user.deletedAt && user.username.toLowerCase() === administrator.username.toLowerCase()))) throw new Error('网页用户标识无效或管理员用户名冲突');
  const sessions = new Map(), failures = new Map();
  const historyFile = path.join(dataDir,'.login-history.json');
  let history = (store ? store.read('login-history') : fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile,'utf8')) : null) || {};
  let auditWrite = null;
  async function persistHistory() {
    // At most one write in flight. If a slow store falls behind, the next
    // snapshot already contains all retained entries, including newer ones.
    let snapshot;
    do {
      snapshot = history;
      try {
        if (store) await store.write('login-history',snapshot);
        else {
          await fs.promises.writeFile(historyFile+'.tmp',JSON.stringify(snapshot),{mode:0o600});
          await fs.promises.rename(historyFile+'.tmp',historyFile);
        }
      } catch { console.error('网页登录记录保存失败'); }
    } while (snapshot !== history);
    auditWrite = null;
  }
  function recordLogin(req,id,success) {
    const entry = {at:now(),peer:req.socket.remoteAddress,device:String(req.headers['user-agent'] || '').slice(0,160),success};
    const previous = Array.isArray(history[id]) ? history[id] : [];
    history = {...history,[id]:[entry,...previous].slice(0,20)};
    for (const key of Object.keys(history)) if (key!=='admin' && !users.some(u=>u.id===key && !u.deletedAt)) delete history[key];
    if (!auditWrite) auditWrite = Promise.resolve().then(persistHistory);
  }
  async function initialPassword(input={}) {
    const value = input.initialPassword || DEFAULT_PASSWORD;
    if (typeof value !== 'string' || value!==DEFAULT_PASSWORD && (value.length<8 || value.length>128)) throw Error('初始密码须为 8–128 位');
    return {...await passwordHash(value),temporaryUntil:now()+86400000};
  }
  let queue = Promise.resolve();
  function mutate(operation) {
    const result = queue.then(async () => {
      const next = structuredClone(users);
      const result = await operation(next);
      if (store) await store.write('web-users',next);
      else { fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600}); fs.renameSync(file+'.tmp',file); }
      users = next;
      return result;
    });
    queue = result.catch(()=>{});
    return result;
  }
  function token(req) {
    const values = (req.headers.cookie || '').split(';').map(s=>s.trim()).filter(s=>s.startsWith('ac_session='));
    return values.length === 1 ? values[0].slice(11) : '';
  }
  function cleanup() {
    for (const [key,session] of sessions) if (session.expires <= now()) sessions.delete(key);
    for (const [key,entry] of failures) if (entry.until <= now()) failures.delete(key);
  }
  function identity(req) {
    cleanup();
    if (admin.authenticated(req)) return administrator;
    const session = sessions.get(token(req));
    const user = session && users.find(user=>!user.deletedAt && user.id === session.id && user.version === session.version);
    return user ? publicUser(user) : null;
  }
  function cookie(value,secure,age) { return `ac_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`; }
  return {
    configured:admin.configured,
    adminUsername:()=>administrator.username,
    async updateAdministrator(username) {
      if (typeof username !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{2,31}$/.test(username)) throw Error('用户名须为 3–32 位字母、数字、下划线、点或短横线');
      const result = queue.then(async()=>{
        if (users.some(user=>!user.deletedAt && user.username.toLowerCase() === username.toLowerCase())) throw Error('用户名已存在');
        if (store) await store.write('admin-profile',{username});
        else {fs.writeFileSync(adminFile+'.tmp',JSON.stringify({username}),{mode:0o600});fs.renameSync(adminFile+'.tmp',adminFile);}
        administrator.username = username;
        return {...administrator};
      });
      queue = result.catch(()=>{});
      return result;
    },
    identity,
    flushLoginHistory: () => auditWrite || Promise.resolve(),
    mfa:admin.mfa,
    security(req,revoke=false) {
      const user = identity(req);
      if (!user) throw Error('请重新登录');
      const active = [];
      if (user.id==='admin') active.push(...admin.sessionInfo(req,revoke));
      else for(const [key,item] of sessions) {
        if (item.id!==user.id || item.version!==users.find(u=>u.id===user.id)?.version) continue;
        if (revoke && key!==token(req)) sessions.delete(key);
        else active.push({current:key===token(req),expires:item.expires});
      }
      return {sessions:active,history:history[user.id] || [],mfa:user.id==='admin' ? admin.mfa : undefined};
    },
    list:()=>users.filter(user=>!user.deletedAt).map(publicUser),
    async login(req,input,secure) {
      const username = typeof input.username === 'string' ? input.username.trim() : administrator.username;
      if (username.toLowerCase() === administrator.username.toLowerCase()) {
        const result = admin.login(req,input,secure);
        if ([200,401].includes(result.status)) recordLogin(req,'admin',result.status===200);
        sessions.delete(token(req));
        return {...result,user:result.status === 200 ? administrator : undefined};
      }
      cleanup();
      const ip = req.socket.remoteAddress || 'unknown';
      if ((failures.get(ip)?.count || 0) >= 10 || (!failures.has(ip) && failures.size >= 2048)) return {status:429,error:'尝试次数过多，请 15 分钟后重试。'};
      const user = users.find(user=>!user.deletedAt && user.username.toLowerCase() === username.toLowerCase());
      // Perform the same expensive check for unknown usernames.
      const valid = await matches(input.password, user || {salt:'unknown-user',hash:'00'.repeat(64)});
      const current = user && valid && users.some(u=>u.id===user.id && u.version===user.version && !u.deletedAt);
      const expired = current && user.mustChangePassword && user.temporaryUntil && user.temporaryUntil <= now();
      if (!current || expired) {
        if (user) recordLogin(req,user.id,false);
        const entry = failures.get(ip) || {count:0,until:now()+900000}; entry.count++; failures.set(ip,entry);
        return {status:401,error:expired ? '初始密码已过期，请联系管理员重置密码，并在 24 小时内登录。' : '用户名或密码不正确，请重试。'};
      }
      failures.delete(ip);
      admin.logout(req,secure); sessions.delete(token(req));
      if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
      const value = crypto.randomBytes(32).toString('base64url');
      sessions.set(value,{id:user.id,version:user.version,expires:now()+43200000});
      recordLogin(req,user.id,true);
      return {status:200,cookie:cookie(value,secure,43200),user:publicUser(user)};
    },
    logout(req,secure) { sessions.delete(token(req)); admin.logout(req,secure); return cookie('',secure,0); },
    async add(username,input) {
      if (typeof username !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{2,31}$/.test(username)) throw new Error('用户名须为 3–32 位字母、数字、下划线、点或短横线');
      return mutate(async next => {
        if (username.toLowerCase() === administrator.username.toLowerCase() || next.some(user=>!user.deletedAt && user.username.toLowerCase() === username.toLowerCase())) throw new Error('用户名已存在');
        if (next.filter(user=>!user.deletedAt).length >= 100) throw new Error('网页用户数量已达上限');
        const user = {id:crypto.randomUUID(),username,...await initialPassword(input),mustChangePassword:true,version:1,createdAt:new Date(now()).toISOString()};
        next.push(user); return publicUser(user);
      });
    },
    async update(id,username) {
      if (typeof username !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{2,31}$/.test(username)) throw new Error('用户名须为 3–32 位字母、数字、下划线、点或短横线');
      return mutate(async next=>{
        const user = next.find(user=>!user.deletedAt && user.id === id);
        if (!user) throw new Error('用户不存在');
        if (username.toLowerCase() === administrator.username.toLowerCase() || next.some(item=>!item.deletedAt && item.id !== id && item.username.toLowerCase() === username.toLowerCase())) throw new Error('用户名已存在');
        if (user.username !== username) { user.username = username; user.version++; }
        return publicUser(user);
      });
    },
    async resetPassword(id,input) {
      return mutate(async next=>{
        const user = next.find(user=>!user.deletedAt && user.id === id);
        if (!user) throw new Error('用户不存在');
        Object.assign(user,await initialPassword(input),{mustChangePassword:true,version:user.version+1});
        return publicUser(user);
      });
    },
    async remove(id) {
      return mutate(async next=>{
        const user = next.find(user=>!user.deletedAt && user.id === id);
        if (!user) throw new Error('用户不存在');
        user.deletedAt = new Date(now()).toISOString(); user.version++;
        return {id:user.id};
      });
    },
    async changePassword(req,input) {
      const current = identity(req);
      if (!current || current.role !== 'user') throw new Error('请先使用用户账号登录');
      const password = input.newPassword;
      if (typeof password !== 'string' || password.length < 8 || password.length > 128 || password === DEFAULT_PASSWORD) throw new Error('新密码须为 8–128 位，且不能使用默认密码');
      const changed = await mutate(async next => {
        if (!identity(req)) throw new Error('登录状态已失效，请重新登录');
        const user = next.find(user=>user.id === current.id);
        if (!await matches(input.currentPassword,user)) throw new Error('原密码不正确');
        if (await matches(password,user)) throw new Error('新密码不能与原密码相同');
        delete user.temporaryUntil;
        Object.assign(user,await passwordHash(password),{mustChangePassword:false,version:user.version+1});
        return publicUser(user);
      });
      // Other browser sessions are invalidated; this session keeps its expiry.
      const session = sessions.get(token(req));
      if (session) session.version = users.find(user=>user.id === changed.id).version;
      return changed;
    }
  };
}
module.exports = {createUserAuth};
