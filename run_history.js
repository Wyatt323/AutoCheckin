const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const MAX_RUNS = 30, MAX_LINES = 3000, PER_RUN_LINES = 800;
const MAX_EVENTS = 1000;
function createRunHistory(dataRoot, store = null) {
  const file = path.join(dataRoot, 'logs', 'run-history.json');
  const generation = randomUUID();
  let eventSequence = 0, recordsRevision = 0;
  // A missing or malformed history cannot prove that a reserved job never ran.
  let readable = false;
  let records = [], events = [], revision = 0, timer = null;
  function trim() {
    // Keep every active task addressable while newer accounts finish/restart.
    const active = records.filter(record => ['running','stopping'].includes(record.state));
    const count = Math.max(0, MAX_RUNS - active.length);
    const completed = count ? records.filter(record => !['running','stopping'].includes(record.state)).slice(-count) : [];
    const retained = new Set([...active, ...completed]);
    records = records.filter(record => retained.has(record));
    events = events.slice(-MAX_EVENTS);
    let remaining = MAX_LINES;
    for (let i = records.length - 1; i >= 0; i--) {
      const count = Math.min(PER_RUN_LINES, remaining);
      records[i].lines = count ? records[i].lines.slice(-count) : [];
      remaining -= records[i].lines.length;
    }
  }
  function flush() {
    clearTimeout(timer); timer = null;
    try {
      trim();
      if (store) return store.write('run-history', {version:2, records, events}).catch(() => { console.error('运行历史保存到数据库失败'); throw new Error('日志存储失败'); });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 2, records, events }), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) { console.error(`运行历史保存失败：${error.message}`); return Promise.reject(error); }
  }
  try {
    const saved = store ? structuredClone(store.read('run-history') || {}) : JSON.parse(fs.readFileSync(file, 'utf8'));
    records = Array.isArray(saved.records) ? saved.records.filter(r => r && typeof r.id === 'string' && Array.isArray(r.lines)) : [];
    events = Array.isArray(saved.events) ? saved.events.filter(r => r && typeof r.id === 'string' && typeof r.account === 'string' && ['message','forward','red_packet'].includes(r.category) && Array.isArray(r.lines)) : [];
    readable = Array.isArray(saved.records) && saved.records.length === records.length;
    eventSequence = events.length;
    for (const record of records) {
      if (['running', 'stopping'].includes(record.state)) {
        record.state = 'failed'; record.finishedAt = new Date().toISOString();
        for (const account of Object.keys(record.accountStates || {})) if (record.accountStates[account] === 'running') record.accountStates[account] = 'failed';
        record.lines.push({ id: (record.lines.at(-1)?.id || 0) + 1, time: record.finishedAt, stream: 'system', text: '服务重启，本次任务已中断', runId: record.id, account: record.account, trigger: record.trigger });
      }
    }
    trim();
    if (records.length || events.length) Promise.resolve(flush()).catch(() => {});
  } catch (error) { if (error.code !== 'ENOENT') { readable = false; console.error(`运行历史读取失败：${error.message}`); } }
  function changed(immediate = false, eventOnly = false) {
    revision++; trim();
    if (!eventOnly) recordsRevision = revision;
    if (immediate) Promise.resolve(flush()).catch(() => {});
    else if (!timer) { timer = setTimeout(() => Promise.resolve(flush()).catch(() => {}), 250); timer.unref(); }
  }
  return {
    create(account, trigger, category = 'checkin', deferFlush = false) {
      const record = { id: randomUUID(), category, account: account || null, trigger, state: 'running', startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, lines: [] };
      records.push(record); changed(!deferFlush); return record;
    },
    changed, flush,
    appendEvent(event) {
      if (!event || typeof event.account !== 'string' || !['message','forward','red_packet'].includes(event.category)) return;
      const time = new Date().toISOString(), id = randomUUID();
      const state = ['completed','failed','running','stopped'].includes(event.state) ? event.state : event.level === 'error' ? 'failed' : 'completed';
      events.push({ id, account:event.account, category:event.category, ruleId:event.ruleId, trigger:event.category === 'message' ? 'scheduled' : 'automatic', state, startedAt:time, finishedAt:time,
        lines:[{ id:1, time, stream:event.level === 'error' ? 'stderr' : 'system', text:String(event.message || '').slice(0,2000) }] });
      eventSequence++; changed(false, true);
    },
    latest: () => records.at(-1),
    timeline() {
      const day = value => new Date(Date.parse(value)+28800000).toISOString().slice(0,10);
      const today = day(new Date().toISOString()), results=[], success=new Map();
      for (const run of records) {
        if ((run.category || 'checkin')!=='checkin') continue;
        for (const account of run.accounts || [run.account]) {
          if (account && run.finishedAt && (run.accountStates?.[account] || run.state)==='completed') success.set(account,run.finishedAt);
        }
        if (run.trigger==='scheduled' && run.ruleId && Number.isFinite(Date.parse(run.startedAt)) && day(run.startedAt)===today) {
          results.push({category:'checkin',ruleId:run.ruleId,account:run.account,time:run.startedAt,state:run.state});
        }
      }
      for (const event of events) {
        if (event.category!=='message' || !event.ruleId || !Number.isFinite(Date.parse(event.startedAt)) || day(event.startedAt)!==today) continue;
        if (!event.lines.some(line=>/定时消息(?:已)?发送至/.test(line.text))) continue;
        results.push({category:'message',ruleId:event.ruleId,account:event.account,time:event.startedAt,state:event.state});
      }
      return {today,results,lastSuccess:Object.fromEntries(success)};
    },
    snapshot: ({ account = '', category = '', ruleId = '', cursor = null } = {}) => {
      // A cursor belongs to one workspace instance and one filter. Only the UI
      // requests deltas; the original snapshot API remains a full read.
      const scope = cursor === null ? null : require('node:crypto').createHash('sha256').update(JSON.stringify([generation,account,category,ruleId])).digest('hex').slice(0,24);
      const [tag,rev,seq] = (cursor || '').split(':');
      const delta = tag === scope && /^\d+$/.test(rev) && /^\d+$/.test(seq) && +rev <= revision && +seq <= eventSequence;
      if (delta && +rev === revision) return {unchanged:true,revision};
      const replaceRuns = !delta || recordsRevision > +rev;
      const first = eventSequence - events.length;
      const offset = delta ? Math.max(0,+seq-first) : 0;
      const slice = ['checkin','plugin'].includes(category) ? [] : events.slice(offset);
      const rows = scope ? slice.map((row,i)=>({...row,eventSequence:first+offset+i+1})) : slice;
      let selected = [...(replaceRuns ? records : []), ...rows];
      if (category) selected = selected.filter(record => (record.category || 'checkin') === category);
      if (ruleId) selected = selected.filter(record => record.ruleId === ruleId);
      if (account === '__all__') selected = selected.filter(record => !record.account);
      else if (account) selected = selected.flatMap(record => {
        const lines = record.lines.filter(line => (line.account || record.account) === account);
        const botResults=record.botResults?.filter(item=>item.account===account);
        if (record.account !== account && !lines.length && !botResults?.length) return [];
        const state = typeof record.accountStates?.[account] === 'string' ? record.accountStates[account] : record.state;
        return [{ ...record, accountStates:undefined, account, state, lines, ...(botResults ? {botResults} : {}) }];
      });
      selected.sort((a,b) => String(a.startedAt).localeCompare(String(b.startedAt)));
      return {revision,records:selected,...(scope ? {cursor:`${scope}:${revision}:${eventSequence}`,delta,replaceRuns,first} : {})};
    },
    hasOccurrence: key => records.some(record=>record.occurrence === key) ? true : readable ? false : null,
    find: id => records.find(record => record.id === id)
  };
}
module.exports = { createRunHistory, MAX_RUNS, MAX_LINES, PER_RUN_LINES, MAX_EVENTS };
