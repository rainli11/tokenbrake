const fs=require('node:fs'),path=require('node:path')
const {sessionKey:key}=require('./policy.cjs')
const {home,mkdir}=require('./state.cjs')
const lines=file=>require('node:readline').createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
function canonical(v){
  if(v===null||typeof v!=='object')return JSON.stringify(v)
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']'
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}'
}
function normalize(r){
  const m=r?.message
  if(r?.type!=='assistant')return
  if(typeof r.sessionId!=='string'||!r.sessionId)return null
  const id=key(r.sessionId), ts=Date.parse(r.timestamp),u=m?.usage
  const fields=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']
  const values=fields.map(k=>Number.isSafeInteger(u?.[k])&&u[k]>0?u[k]:0)
  const tools=[]
  for(const t of Array.isArray(m?.content)?m.content:[]){
    if(t?.type!=='tool_use'||typeof t.id!=='string'||!t.id)continue
    const name=['Agent','Task','Read','Write','Edit','Bash','Glob','Grep','WebFetch','WebSearch'].includes(t.name)?t.name:'Other'
    tools.push([key(t.id),name,t.input==null?null:key(canonical([t.name,t.input]))])
  }
  const msg=typeof m?.id==='string'&&m.id?key(m.id):null
  if(!msg&&!tools.length)return null
  return [id,Number.isFinite(ts)?ts:null,typeof r.cwd==='string'?key(r.cwd):null,msg,values,tools]
}
function validCache(row){
  const hex=v=>typeof v==='string'&&/^[a-f0-9]{16}$/.test(v)
  const [id,t,p,m,counts,tools]=row
  return hex(id)&&(t===null||Number.isFinite(new Date(t).getTime())&&typeof t==='number')&&
    (p===null||hex(p))&&(m===null||hex(m))&&Array.isArray(counts)&&counts.length===4&&
    counts.every(n=>Number.isSafeInteger(n)&&n>=0)&&Array.isArray(tools)&&
    tools.every(([k,name,h])=>hex(k)&&typeof name==='string'&&/^[A-Za-z]{1,20}$/.test(name)&&(h===null||hex(h)))
}
const schema='tokenbrake/2'
async function checkCache(dest){
  const digest=require('node:crypto').createHash('sha256')
  let number=0,done=false
  for await(const line of lines(dest)){
    if(done)throw Error('trailing records')
    if(!number++&&line===schema)continue
    if(line.startsWith('end:')){
      if(line!=='end:'+digest.digest('hex'))throw Error('checksum mismatch')
      done=true
    }else{
      if(!validCache(JSON.parse(line)))throw Error('schema mismatch')
      digest.update(line+'\n')
    }
  }
  if(!done)throw Error('incomplete cache')
}
async function* records(file,{cache,names},stats){
  const st=fs.statSync(file)
  const dest=path.join(home,'cache-v2',key(file+':'+st.size+':'+st.mtimeMs)+'.cache')
  const enabled=cache&&!names
  if(enabled&&fs.existsSync(dest)){
    let valid=false
    try{await checkCache(dest);valid=true}
    catch{console.error('Rebuilding corrupt cache for',file)}
    if(valid){
      stats.cached++
      for await(const line of lines(dest)){
        if(line!==schema&&!line.startsWith('end:'))yield JSON.parse(line)
      }
      return
    }
  }
  let tmp,fd,number=0,bad=false,buffer=schema+'\n'
  const digest=require('node:crypto').createHash('sha256')
  try{
    if(enabled){
      mkdir(path.dirname(dest))
      tmp=dest+'.'+require('node:crypto').randomUUID()
      fd=fs.openSync(tmp,'wx',0o600)
    }
    for await(const line of lines(file)){
      number++
      if(!line.trim())continue
      let r,a
      try{r=JSON.parse(line);a=normalize(r)}catch{a=null}
      if(a===undefined)continue
      if(!a){
        bad=true
        if(++stats.skipped<=20)console.error('Skipped invalid record',file+':'+number)
        continue
      }
      if(enabled){
        const encoded=JSON.stringify(a)+'\n'
        digest.update(encoded)
        buffer+=encoded
        if(buffer.length>65536){fs.writeSync(fd,buffer);buffer=''}
      }
      if(names&&a[2])a[2]=r.cwd.split(/[\\/]/).filter(Boolean).pop()?.slice(0,60)||'—'
      yield a
    }
    if(enabled&&!bad){
      fs.writeSync(fd,buffer+'end:'+digest.digest('hex')+'\n')
      fs.closeSync(fd);fd=undefined
      fs.renameSync(tmp,dest);tmp=undefined
    }
  }finally{
    if(fd!==undefined)fs.closeSync(fd)
    if(tmp)fs.rmSync(tmp,{force:true})
  }
}
module.exports={normalize,records,canonical}
