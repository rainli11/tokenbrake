const fs=require('node:fs'),path=require('node:path')
const {home}=require('./state.cjs')
const {sessionKey:key}=require('./policy.cjs')
const file=path.join(home,'limits.json')
const DAY=86400000,fields=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']
const positive=v=>Number.isSafeInteger(v)&&v>0
function validate(obj){
  if(!obj||Array.isArray(obj)||typeof obj!=='object')throw Error('Expected limits object')
  for(const [name,value] of Object.entries(obj)){
    if(name==='autoGC'){
      if(typeof value!=='boolean')throw Error('autoGC must be boolean')
    }else if(name==='burst'){
      if(!positive(value?.calls)||!positive(value?.seconds)||value.seconds>86400||Object.keys(value).length!==2)throw Error('Invalid burst policy')
    }else if(name==='timezone'){
      if(typeof value!=='string')throw Error('Invalid timezone')
      new Intl.DateTimeFormat('en',{timeZone:value})
    }else if(name==='dailyReset'){
      if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw Error('Use HH:MM')
    }else if(name==='projectIds'){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([p,id])=>!path.isAbsolute(p)||typeof id!=='string'||!id.trim()))throw Error('Use absolute project paths mapped to IDs')
    }else if(name==='prices'){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.values(value).some(r=>!Array.isArray(r)||r.length!==4||!r.every(n=>Number.isFinite(n)&&n>=0)))throw Error('Prices require four nonnegative per-million rates per model')
    }else if(name==='dailyEstimatedUSD'){
      if(!Number.isFinite(value)||value<=0||!Object.keys(obj.prices||{}).length)throw Error('USD limit needs prices and a positive threshold')
    }else if(!['globalDailyCalls','projectDailyCalls','dailyObservedTokens'].includes(name)||!positive(value))throw Error('Invalid limit: '+name)
  }
  return obj
}
function load(){
  if(!fs.existsSync(file))return {}
  try{return validate(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')))}
  catch{throw Error('Invalid limits.json. Check JSON, positive limits, timezone, reset and prices.')}
}
function clock({timezone='UTC',dailyReset='00:00'}={}){
  const [h,m]=dailyReset.split(':').map(Number)
  if(timezone==='UTC')return t=>Math.floor((t-60000*(60*h+m))/DAY)
  const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
  return t=>{
    const o=Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,Number(x.value)]))
    return Math.floor(Date.UTC(o.year,o.month-1,o.day,o.hour-h,o.minute-m)/DAY)
  }
}
function price(values,rates){
  return Array.isArray(rates)?values.reduce((sum,n,i)=>sum+n*rates[i],0)/1e6:null
}
const MAX_BYTES=64*1024*1024
function observe(db,file,now,limits){
  if(typeof file!=='string'||!path.isAbsolute(file)||!file.endsWith('.jsonl')||!fs.lstatSync(file).isFile())throw Error('Missing transcript')
  const source=key(path.resolve(file)),prev=db.prepare('SELECT * FROM cursors WHERE source=?').get(source)
  const fd=fs.openSync(file,'r')
  try{
    const st=fs.fstatSync(fd),stamp=[st.dev,st.ino,st.birthtimeMs].join(':')
    function read(offset,size){
      const buf=Buffer.alloc(size)
      if(fs.readSync(fd,buf,0,size,offset)!==size)throw Error('Transcript changed')
      return buf
    }
    const tail=end=>key(read(Math.max(0,end-128),Math.min(end,128)))
    let offset=prev?.offset||0
    if(prev&&(prev.stamp!==stamp||st.size<offset||tail(offset)!==prev.tail))offset=0
    const bytes=st.size-offset
    if(bytes>MAX_BYTES)throw Error('Transcript backlog exceeds 64 MiB')
    const messages=new Map(),day=clock(limits),today=day(now)
    let pending='',undated=0,unknown=0
    const decoder=new (require('node:string_decoder').StringDecoder)('utf8')
    function parse(line){
      if(!line.trim())return
      const r=JSON.parse(line),m=r?.message
      if(r?.type!=='assistant'||!m?.usage)return
      const ts=Date.parse(r.timestamp)
      if(!Number.isFinite(ts)||!m.id){undated++;return}
      if(day(ts)!==today)return
      const id=key(m.id)
      const acc=messages.get(id)||{values:[0,0,0,0],model:m.model}
      fields.forEach((k,i)=>{const n=m.usage[k];if(positive(n))acc.values[i]=Math.max(acc.values[i],n)})
      if(!Array.isArray(limits.prices?.[m.model]))unknown++
      messages.set(id,acc)
    }
    for(let pos=offset;pos<st.size;pos+=65536){
      const lines=(pending+decoder.write(read(pos,Math.min(65536,st.size-pos)))).split('\n')
      pending=lines.pop()
      for(const line of lines)parse(line)
    }
    parse(pending+decoder.end())
    return {messages,source,prev,stamp,offset:st.size,tail:tail(st.size),bytes,undated,unknown,today}
  }finally{fs.closeSync(fd)}
}
function apply(db,s,now,limits){
  const latest=db.prepare('SELECT * FROM cursors WHERE source=?').get(s.source)
  if(JSON.stringify(latest)!==JSON.stringify(s.prev)){
    if(latest&&latest.stamp===s.stamp&&latest.offset===s.offset&&latest.tail===s.tail)
      return db.prepare('SELECT * FROM volume WHERE day=?').get(s.today)||{tokens:0,usd:0}
    throw Error('Transcript concurrently updated. Retry.')
  }
  const get=db.prepare('SELECT * FROM usage WHERE day=? AND msg=?')
  const put=db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?)')
  let delta=0,cost=0
  for(const [id,{values,model}] of s.messages){
    const old=get.get(s.today,id)
    const nums=values.map((n,i)=>Math.max(n,old?.['abcd'[i]]||0))
    const usd=price(nums,limits.prices?.[model])??old?.usd??0
    delta+=nums.reduce((sum,v,i)=>sum+v-(old?.['abcd'[i]]||0),0)
    cost+=usd-(old?.usd||0)
    put.run(s.today,id,...nums,usd)
  }
  db.prepare('INSERT INTO volume VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens,usd=usd+excluded.usd').run(s.today,delta,cost)
  db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?,?)').run(s.source,s.offset,s.stamp,s.tail,now)
  return db.prepare('SELECT * FROM volume WHERE day=?').get(s.today)
}
module.exports={load,validate,clock,price,file,observe,apply,fields}
