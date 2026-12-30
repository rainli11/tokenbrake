const fs=require('node:fs'),path=require('node:path')
const {home}=require('./state.cjs')
const {sessionKey:key}=require('./policy.cjs')
const file=path.join(home,'limits.json')
function validate(obj){
  if(!obj||Array.isArray(obj)||typeof obj!=='object')throw Error('Expected limits object')
  const positive=v=>Number.isSafeInteger(v)&&v>0
  for(const [name,value] of Object.entries(obj)){
    if(name==='burst'){
      if(!positive(value?.calls)||!positive(value?.seconds)||value.seconds>86400||
        Object.keys(value).length!==2)throw Error('Invalid burst: calls and seconds (1–86400) required')
    }else if(!['globalDailyCalls','projectDailyCalls','dailyObservedTokens'].includes(name)||!positive(value)){
      throw Error('Unsupported or invalid limit: '+name)
    }
  }
  return obj
}
function load(){
  if(!fs.existsSync(file))return {}
  return validate(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')))
}
// Read local cumulative snapshots without persisting message content.
function observe(file,now){
  if(typeof file!=='string'||!path.isAbsolute(file)||!file.endsWith('.jsonl')||!fs.lstatSync(file).isFile())
    throw Error('Missing local transcript')
  const start=Math.floor(now/86400000)*86400000
  const messages=new Map()
  function consume(line){
    if(!line.trim())return
    const r=JSON.parse(line)
    const t=Date.parse(r?.timestamp),m=r?.message
    if(r?.type!=='assistant'||!m?.id||!m.usage||!(t>=start&&t<=now))return
    const counters=messages.get(m.id)||{}
    for(const k of ['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']){
      const n=m.usage[k]
      if(Number.isSafeInteger(n)&&n>0)counters[k]=Math.max(n,counters[k]||0)
    }
    messages.set(m.id,counters)
  }
  const fd=fs.openSync(file,'r'),buf=Buffer.alloc(65536)
  const decoder=new (require('node:string_decoder').StringDecoder)('utf8')
  let pending='',n
  try{
    while((n=fs.readSync(fd,buf,0,buf.length,null))>0){
      const lines=(pending+decoder.write(buf.subarray(0,n))).split('\n')
      pending=lines.pop()
      for(const line of lines)consume(line)
    }
    consume(pending+decoder.end())
  }finally{fs.closeSync(fd)}
  let total=0
  for(const usage of messages.values())for(const n of Object.values(usage))total+=n
  return {source:key(path.resolve(file)),observed:total}
}
function check(limits,rows,current){
  const start=Math.floor(current.time/86400000)*86400000
  const allowed=rows.filter(r=>r.decision==='ALLOW')
  const today=allowed.filter(r=>r.time>=start)
  if(today.length>=limits.globalDailyCalls)return 'globalDailyCalls'
  if(today.filter(r=>r.project===current.project).length>=limits.projectDailyCalls)return 'projectDailyCalls'
  if(limits.burst&&allowed.filter(r=>r.time>current.time-limits.burst.seconds*1000).length>=limits.burst.calls)return 'burst'
  if(limits.dailyObservedTokens){
    const high=new Map()
    for(const row of [...rows,current]){
      if(row.time>=start&&row.source)high.set(row.source,Math.max(high.get(row.source)||0,row.observed))
    }
    let sum=0
    for(const n of high.values())sum+=n
    if(sum>=limits.dailyObservedTokens)return 'dailyObservedTokens'
  }
}
module.exports={load,check,observe,validate,file}
