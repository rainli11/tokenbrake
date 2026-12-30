const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {sessionKey:key,isDelegationTool,decide}=require('./policy.cjs')
const {home,mkdir}=require('./state.cjs')
const {projects}=require('./doctor.cjs')
const lines=file=>require('node:readline').createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
function desktop(){
  const roots=[]
  if(!process.env.LOCALAPPDATA)return roots
  function visit(dir,depth){
    if(!depth){
      const p=path.join(dir,'.claude','projects')
      if(fs.existsSync(p))roots.push(p)
      return
    }
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}))
      if(entry.isDirectory())visit(path.join(dir,entry.name),depth-1)
  }
  for(const name of ['Claude','Claude-3p']){
    const dir=path.join(process.env.LOCALAPPDATA,name,'local-agent-mode-sessions')
    try{if(fs.existsSync(dir))visit(dir,3)}catch(e){console.error('Desktop discovery:',e.code)}
  }
  return roots
}
function* files(p,stats,follow,visited){
  try{
    if(!follow&&fs.lstatSync(p).isSymbolicLink()){stats.links++;return}
    const real=fs.realpathSync(p)
    if(visited.has(real))return
    visited.add(real)
    const stat=fs.statSync(real)
    if(stat.isDirectory()){
      for(const name of fs.readdirSync(real))yield* files(path.join(real,name),stats,follow,visited)
    }else if(stat.isFile()&&real.endsWith('.jsonl'))yield real
  }catch{stats.failed++}
}
// Partition by identity, not session. Even a single long session can span all shards.
function partition(dir,prefix){
  const buffers=new Map()
  function flush(i){
    const str=buffers.get(i)
    if(str)fs.appendFileSync(path.join(dir,prefix+i),str,{mode:0o600})
    buffers.set(i,'')
  }
  return {
    add(identity,row){
      const i=parseInt(identity.slice(0,2),16)%64
      buffers.set(i,(buffers.get(i)||'')+JSON.stringify(row)+'\n')
      if(buffers.get(i).length>=32768)flush(i)
    },
    *parts(){
      for(const i of buffers.keys()){
        flush(i)
        yield path.join(dir,prefix+i)
      }
    }
  }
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
    tools.push([key(t.id),name,t.input==null?null:key(JSON.stringify([t.name,t.input]))])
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
async function aggregate(events,patterns,groups){
  for(const file of events.parts()){
    const seen=new Map()
    for await(const line of lines(file)){
      const [id,type,k,v]=JSON.parse(line),identity=id+type+k,g=groups.get(id)
      const prev=seen.get(identity)
      if(type==='m'){
        if(!prev)g.messages++
        const counters=prev||[0,0,0,0]
        for(const [i,name] of ['input','output','read','write'].entries()){
          if(v[i]>counters[i]){g[name]+=v[i]-counters[i];counters[i]=v[i]}
        }
        seen.set(identity,counters)
      }else if(!prev){
        seen.set(identity,true)
        if(isDelegationTool(v[0]))g.calls++
        if(v[1])patterns.add(v[1],[id,...v])
      }
    }
  }
  for(const file of patterns.parts()){
    const counts=new Map()
    for await(const line of lines(file))counts.set(line,(counts.get(line)||0)+1)
    for(const [line,n] of counts){
      if(n<2)continue
      const [id,name,k]=JSON.parse(line),g=groups.get(id)
      g[isDelegationTool(name)?'delegationRepeats':'toolRepeats']+=n-1
      g.patterns.push({name,hash:k.slice(0,8),n})
      g.patterns.sort((a,b)=>b.n-a.n)
      if(g.patterns.length>10)g.patterns.pop()
    }
  }
}
async function audit(source,options={}){
  const {days=30,limit=2,follow=false,names=false,cache=false}=options
  const demo=source==='--demo',all=demo||options.all
  const roots=demo?[path.join(__dirname,'../example.jsonl')]:source==='--desktop'?desktop():[source||projects]
  if(!roots.length||!roots.some(f=>fs.existsSync(f)))throw Error('No logs found. Pass a JSONL path, --desktop or --demo.')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tokenbrake-'))
  const groups=new Map(),visited=new Set(),now=Date.now()
  const stats={logs:0,failed:0,skipped:0,links:0,undated:0,cached:0}
  const events=partition(dir,'events'),patterns=partition(dir,'patterns')
  try{
    for(const root of roots)for(const file of files(root,stats,follow,visited)){
      stats.logs++
      let tmp,fd
      try{
        const st=fs.statSync(file)
        const dest=path.join(home,'cache-v1',key(file+':'+st.size+':'+st.mtimeMs)+'.cache')
        const use=cache&&!names&&fs.existsSync(dest)
        if(use)stats.cached++
        else if(cache&&!names){
          mkdir(path.dirname(dest))
          tmp=dest+'.'+require('node:crypto').randomUUID()
          fd=fs.openSync(tmp,'wx',0o600)
        }
        let buffer=''
        for await(const line of lines(use?dest:file)){
          if(!line.trim())continue
          let r,a
          try{r=JSON.parse(line);a=use?r:normalize(r)}catch{a=null}
          if(a===undefined)continue
          if(fd!==undefined){
            buffer+=JSON.stringify(a)+'\n'
            if(buffer.length>65536){fs.writeSync(fd,buffer);buffer=''}
          }
          if(!a){stats.skipped++;continue}
          if(use&&!validCache(a))throw Error('Invalid cached data')
          const [id,t,project,msg,values,tools]=a
          if(t===null)stats.undated++
          if(!all&&(t===null||t>now||now-t>days*86400000))continue
          if(!groups.has(id))groups.set(id,{id,project:'—',first:null,last:null,messages:0,input:0,output:0,read:0,write:0,calls:0,delegationRepeats:0,toolRepeats:0,patterns:[]})
          const g=groups.get(id)
          if(project&&g.project==='—')g.project=names?r.cwd.split(/[\\/]/).filter(Boolean).pop()?.slice(0,60)||'—':project.slice(0,8)
          if(t!==null){g.first=Math.min(t,g.first??t);g.last=Math.max(t,g.last??t)}
          if(msg)events.add(msg,[id,'m',msg,values])
          for(const [k,name,fingerprint] of tools)events.add(k,[id,'t',k,[name,fingerprint]])
        }
        if(fd!==undefined){
          fs.writeSync(fd,buffer);fs.closeSync(fd);fd=undefined
          fs.renameSync(tmp,dest);tmp=undefined
        }
      }catch(e){
        if(['ENOSPC','ENOMEM'].includes(e.code))throw e
        stats.failed++
        console.error('Partial scan:',e.code||'invalid record')
      }finally{
        if(fd!==undefined)fs.closeSync(fd)
        if(tmp)fs.rmSync(tmp,{force:true})
      }
    }
    await aggregate(events,patterns,groups)
    const rows=Array.from(groups.values(),g=>({...g,total:g.input+g.output+g.read+g.write,repeats:g.delegationRepeats+g.toolRepeats,over:decide(g.calls,limit).over})).sort((a,b)=>b.total-a.total)
    if(!rows.length)throw Error('No matching sessions. Try --all for undated logs. '+JSON.stringify(stats))
    return {rows,days,all:!!all,demo,limit,...stats}
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
module.exports={audit,normalize,desktop}
