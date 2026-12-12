'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const {pipeline} = require('node:stream/promises');
const {promisify} = require('node:util');
const {once} = require('node:events');
const magic = Buffer.from('ACB1');
const archiveName = /^AutoCheckin-\d{13}-[a-f0-9]{8}\.acb$/;
const derive = (secret,salt)=>promisify(crypto.scrypt)(secret,salt,32,{N:65536,maxmem:128*1024*1024});

function createMaintenance(root, secret = process.env.BACKUP_KEY || '') {
  const dir = path.join(root,'.backups');
  const settings = path.join(root,'.maintenance.json');
  const enabled = secret.length >= 16;
  const local = path.join(__dirname,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const python = process.env.PYTHON_BIN || (fs.existsSync(local) ? local : process.platform==='win32' ? 'python' : 'python3');
  let busy = false, timer, lastError = '', lastClean = 0;
  let policy = {daily:false,keep:7,days:30,cleanup:false};
  if (fs.existsSync(settings)) policy = {...policy,...JSON.parse(fs.readFileSync(settings,'utf8'))};
  async function worker(args, consume) {
    const env = {...process.env,AUTOCHECKIN_DATA_DIR:root};
    delete env.BACKUP_KEY; delete env.ADMIN_PASSWORD;
    const child = spawn(python,[path.join(__dirname,'maintenance.py'),...args],{env,stdio:['ignore','pipe','ignore'],windowsHide:true,timeout:300000});
    const result = once(child,'close');
    let text='';
    try {
      if (!consume) child.stdout.on('data',data=>{text+=data;});
      const [[code]] = await Promise.all([result, consume?.(child.stdout)]);
      if (code !== 0) throw Error('存储操作失败，请检查数据目录、数据库和 Python 环境');
      return text ? JSON.parse(text) : null;
    } catch (error) {child.kill();throw error;}
  }
  async function archives() {
    if (!fs.existsSync(dir)) return [];
    if ((await fsp.lstat(dir)).isSymbolicLink()) throw Error('备份目录不能为符号链接');
    const entries = await fsp.readdir(dir,{withFileTypes:true});
    return entries.filter(e=>e.isFile() && archiveName.test(e.name)).map(e=>e.name).sort().reverse();
  }
  async function download(name) {
    if (!archiveName.test(name) || !(await archives()).includes(name)) throw Error('备份不存在');
    return path.join(dir,name);
  }
  async function backup() {
    if (!enabled) throw Error('请先设置至少 16 位 BACKUP_KEY 并重启服务');
    await fsp.mkdir(dir,{recursive:true,mode:0o700});
    await archives();
    const file = path.join(dir,`AutoCheckin-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.acb`);
    const salt=crypto.randomBytes(16), iv=crypto.randomBytes(12);
    const cipher=crypto.createCipheriv('aes-256-gcm',await derive(secret,salt),iv);
    try {
      await fsp.writeFile(file+'.tmp',Buffer.concat([magic,salt,iv]),{mode:0o600,flag:'wx'});
      await worker(['pack'],input=>pipeline(input,cipher,fs.createWriteStream(file+'.tmp',{flags:'a'})));
      await fsp.appendFile(file+'.tmp',cipher.getAuthTag());
      await fsp.rename(file+'.tmp',file);
      for (const old of (await archives()).slice(policy.keep)) await fsp.unlink(path.join(dir,old));
      lastError='';
      return file;
    } finally {await fsp.unlink(file+'.tmp').catch(()=>{});}
  }
  async function restore(file,destination) {
    if (!enabled || !file || !destination || fs.existsSync(destination)) throw Error('请设置 BACKUP_KEY，并指定备份文件与不存在的新目录');
    const size=(await fsp.stat(file)).size;
    if (size<=48) throw Error('备份不完整');
    const header=Buffer.alloc(32),tag=Buffer.alloc(16);
    const handle=await fsp.open(file,'r');
    try {await handle.read(header,0,32,0);await handle.read(tag,0,16,size-16);} finally {await handle.close();}
    if (!header.subarray(0,4).equals(magic)) throw Error('未知备份格式');
    const decipher=crypto.createDecipheriv('aes-256-gcm',await derive(secret,header.subarray(4,20)),header.subarray(20));
    decipher.setAuthTag(tag);
    const tmp=await fsp.mkdtemp(path.join(os.tmpdir(),'ac-restore-'));
    const zip=path.join(tmp,'snapshot.zip');
    try {
      await pipeline(fs.createReadStream(file,{start:32,end:size-17}),decipher,fs.createWriteStream(zip,{mode:0o600,flags:'wx'}));
      await worker(['restore',zip,path.resolve(destination)]);
    } finally {await fsp.unlink(zip).catch(()=>{});await fsp.rmdir(tmp);}
  }
  async function execute(action,input={}) {
    if (busy) throw Error('正在执行存储操作，请稍后再试');
    busy=true;
    try {
      if (action==='settings') {
        const {daily,keep,days,cleanup}=input;
        if (typeof daily!=='boolean'||typeof cleanup!=='boolean'||!Number.isInteger(keep)||keep<1||keep>30||!Number.isInteger(days)||days<7||days>365) throw Error('备份保留 1–30 份，报告保留 7–365 天');
        if (daily && !enabled) throw Error('尚未设置 BACKUP_KEY');
        const next={daily,keep,days,cleanup};
        await fsp.writeFile(settings+'.tmp',JSON.stringify(next),{mode:0o600});await fsp.rename(settings+'.tmp',settings);policy=next;
      } else if (action==='backup') await backup();
      else if (!['inspect','clean'].includes(action)) throw Error('不支持的存储操作');
      const usage=await worker([action==='clean'?'clean':'inspect',String(policy.days)]);
      const files=[];
      for(const name of await archives()) files.push({name,time:Number(name.split('-')[1]),bytes:(await fsp.stat(path.join(dir,name))).size});
      return {usage,files,policy,enabled,lastError};
    } finally {busy=false;}
  }
  async function tick() {
    if(busy) return;
    try {
      if (policy.daily) {
        const last=Number((await archives())[0]?.split('-')[1] || 0);
        if(Date.now()-last>=86400000) await execute('backup');
      }
      if (policy.cleanup && Date.now()-lastClean>=86400000) {await execute('clean');lastClean=Date.now();}
      lastError='';
    } catch {lastError='上次自动维护失败，请检查存储空间、权限和密钥。';console.error(lastError);}
  }
  return {execute,download,restore,start(){timer=setInterval(tick,3600000);timer.unref();void tick();},stop(){clearInterval(timer);}};
}
module.exports={createMaintenance};
if(require.main===module) {
  const task=createMaintenance(path.resolve(process.env.AUTOCHECKIN_DATA_DIR || __dirname));
  const [action,file,destination]=process.argv.slice(2);
  const result=action==='restore' ? task.restore(file,destination) : task.execute(action);
  result.then(value=>console.log(value || '恢复完成')).catch(()=>{console.error('操作失败：请检查密钥、备份完整性、目标目录和数据库（恢复必须使用新目录及空库）。');process.exitCode=1;});
}
