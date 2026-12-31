const fs=require('node:fs'),path=require('node:path')
const {sessionKey:key}=require('./policy.cjs')
const store=require('./db.cjs'),budget=require('./budget.cjs')
function projectKey(cwd,ids={}){
  let dir=path.resolve(cwd||'.')
  const norm=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p)
  const roots=new Map(Object.entries(ids).map(([p,id])=>[norm(p),id]))
  let git,settings
  for(;;){
    if(roots.has(norm(dir)))return key('project:'+roots.get(norm(dir)))
    if(!git&&fs.existsSync(path.join(dir,'.git')))git=dir
    if(!settings&&fs.existsSync(path.join(dir,'.claude','settings.local.json')))settings=dir
    if(dir===path.dirname(dir))break
    dir=path.dirname(dir)
  }
  return key(git||settings||path.resolve(cwd||'.'))
}
function record(event,limit,t){
  const limits=budget.load(),clock=budget.clock(limits)
  const session=key(event.session_id),request=key(event.tool_use_id)
  const project=projectKey(event.cwd,limits.projectIds)
  return store.open(db=>{
    let snapshot,problem
    if(limits.dailyObservedTokens||limits.dailyEstimatedUSD){
      try{snapshot=budget.observe(db,event.transcript_path,t??Date.now(),limits)}
      catch{problem='transcript unavailable'}
      if(snapshot?.undated)problem='missing timestamp or message ID'
      if(snapshot?.unknown&&limits.dailyEstimatedUSD)problem='model missing price'
    }
    return store.transaction(db,()=>{
      const now=t??Date.now(),day=clock(now)
      const policy=key(JSON.stringify(limits))
      const previous=db.prepare('SELECT 1 FROM slots WHERE session=? AND request=?').get(session,request)
      const row={time:now,session,request,project,tool:event.tool_name,cap:limit,policy,
        live:event.hook_event_name==='PreToolUse'&&typeof event.permission_mode==='string'&&typeof event.transcript_path==='string'}
      const settingsKey=key(JSON.stringify([limits.timezone,limits.dailyReset,limits.projectIds,limits.prices]))
      const old=db.prepare("SELECT v FROM meta WHERE k='basis'").get()
      if(!old)db.prepare("INSERT INTO meta VALUES('basis',?)").run(settingsKey)
      else if(old.v!==settingsKey)problem='policy changed: run doctor --repair'
      let volume
      if(snapshot&&!problem){
        if(snapshot.today!==day)problem='day changed: retry'
        else volume=budget.apply(db,snapshot,now,limits)
      }
      let reason=problem
      if(!previous&&!reason){
        const current=db.prepare('SELECT used,extra FROM sessions WHERE id=?').get(session)
        if(current&&current.used>=limit+current.extra)reason='session'
        else if(limits.globalDailyCalls&&store.counter(db,day,'*')>=limits.globalDailyCalls)reason='globalDailyCalls'
        else if(limits.projectDailyCalls&&store.counter(db,day,project)>=limits.projectDailyCalls)reason='projectDailyCalls'
        else if(limits.burst&&db.prepare("SELECT 1 FROM events WHERE decision='ALLOW' AND time>? ORDER BY time DESC LIMIT 1 OFFSET ?").get(now-1000*limits.burst.seconds,limits.burst.calls-1))reason='burst'
        else if(limits.dailyObservedTokens&&volume.tokens>=limits.dailyObservedTokens)reason='dailyObservedTokens'
        else if(limits.dailyEstimatedUSD&&volume.usd>=limits.dailyEstimatedUSD)reason='dailyEstimatedUSD'
        if(!reason){
          db.prepare('INSERT INTO slots VALUES(?,?)').run(session,request)
          db.prepare('INSERT INTO sessions(id,used,updated) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET used=used+1,updated=excluded.updated').run(session,now)
        }
      }
      if(previous||reason)db.prepare('UPDATE sessions SET updated=? WHERE id=?').run(now,session)
      row.reason=reason
      row.decision=reason?'DENY':previous?'RETRY':'ALLOW'
      store.add(db,row,day)
      return reason
    })
  })
}
function read(days=30,now=Date.now()){
  if(!fs.existsSync(store.file)||Number(process.versions.node.split('.')[0])<22)return []
  return store.open(db=>db.prepare('SELECT * FROM events WHERE time BETWEEN ? AND ? ORDER BY time,rowid').all(now-days*store.DAY,now))
}
function coverage(days){
  const map=new Map()
  for(const r of read(days))map.set(r.session+r.request,r.decision)
  return map
}
function status(){
  return store.open(db=>db.prepare('SELECT id AS session,used,extra,updated FROM sessions ORDER BY updated DESC').all())
}
async function grant(id,value,input=process.stdin,output=process.stdout){
  const n=require('./policy.cjs').cap(value)
  if(!value||!/^[0-9a-f]{16}$/.test(id)||!input.isTTY||!output.isTTY)throw Error('Grant requires a valid session, increment and interactive terminal')
  const rl=require('node:readline/promises').createInterface({input,output})
  try{
    if(await rl.question('Add '+n+' slots to '+id+'? Type GRANT: ')!=='GRANT')throw Error('Cancelled')
    return store.write(db=>{
      if(!db.prepare('UPDATE sessions SET extra=extra+?,updated=? WHERE id=?').run(n,Date.now(),id).changes)throw Error('Unknown session')
      return {id,added:n}
    })
  }finally{rl.close()}
}
module.exports={record,read,coverage,projectKey,status,grant}
