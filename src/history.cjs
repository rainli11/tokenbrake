const fs=require('node:fs'),path=require('node:path')
const {home,mkdir,reserve}=require('./state.cjs')
const {sessionKey:key}=require('./policy.cjs')
const journal=path.join(home,'history')
const day=now=>new Date(now).toISOString().slice(0,10)
function read(days=30,now=Date.now(),strict=false){
  if(!fs.existsSync(journal))return []
  const rows=[]
  for(const name of fs.readdirSync(journal).sort()){
    if(!/^\d{4}-\d\d-\d\d\.jsonl$/.test(name)||name.slice(0,10)<day(now-days*86400000))continue
    for(const line of fs.readFileSync(path.join(journal,name),'utf8').split('\n')){
      if(!line)continue
      try{
        const r=JSON.parse(line)
        if(!Number.isSafeInteger(r.time)||!['ALLOW','DENY','RETRY'].includes(r.decision)||
          ![r.session,r.request,r.project].every(x=>typeof x==='string'&&/^[0-9a-f]{16}$/.test(x)))throw Error('Invalid history')
        if(r.time>=now-days*86400000&&r.time<=now)rows.push(r)
      }catch(e){
        if(strict)throw e
        console.error('Incomplete history:',name)
      }
    }
  }
  return rows
}
function projectKey(cwd){
  let dir=path.resolve(cwd||'.')
  while(dir!==path.dirname(dir)){
    if(fs.existsSync(path.join(dir,'.git'))||fs.existsSync(path.join(dir,'.claude','settings.local.json')))return key(dir)
    dir=path.dirname(dir)
  }
  return key(path.resolve(cwd||'.'))
}
function locked(fn){
  mkdir(journal)
  const lock=path.join(journal,'active.lock')
  const until=Date.now()+4000
  while(true){
    try{fs.mkdirSync(lock);break}
    catch(e){
      if(e.code!=='EEXIST'||Date.now()>=until)throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15)
    }
  }
  try{return fn()}
  finally{
    try{fs.rmdirSync(lock)}catch(e){console.error('TokenBrake: check active.lock',e.code)}
  }
}
function record(event,limit,now){
  const budget=require('./budget.cjs')
  const limits=budget.load()
  let snapshot,unavailable=false
  if(limits.dailyObservedTokens){
    try{snapshot=budget.observe(event.transcript_path,now??Date.now())}
    catch{unavailable=true}
  }
  return locked(()=>{
    now??=Date.now()
    const incomplete=path.join(journal,'incomplete')
    if(fs.existsSync(incomplete))throw Error('Incomplete history')
    const session=key(event.session_id),request=key(event.tool_use_id)
    const project=projectKey(event.cwd)
    const file=path.join(journal,day(now)+'.jsonl')
    const rows=read(1,now,true)
    const previous=rows.some(r=>r.session===session&&r.request===request&&r.decision==='ALLOW')
    const row={time:now,session,request,project,tool:event.tool_name,cap:limit,policy:key(JSON.stringify(limits)),...snapshot}
    let reason
    if(!previous){
      reason=unavailable?'transcript unavailable':budget.check(limits,rows,row)
      if(!reason){
        try{if(!reserve(event,limit))reason='session'}
        catch{reason='state unavailable'}
      }
    }
    row.decision=reason?'DENY':previous?'RETRY':'ALLOW'
    row.reason=reason||'ok'
    try{fs.appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600})}
    catch(e){
      console.error('TokenBrake: decision logging failed',e.code)
      try{fs.writeFileSync(path.join(journal,'incomplete'),'1')}catch{}
    }
    return reason
  })
}
function coverage(days){
  const map=new Map()
  for(const r of read(days))map.set(r.session+r.request,r.decision)
  return map
}
module.exports={record,read,coverage,journal,day,projectKey}
