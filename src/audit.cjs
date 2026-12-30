const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {sessionKey:key,isDelegationTool,decide}=require('./policy.cjs')

const {projects,desktop,files}=require('./discovery.cjs')
const {records,normalize}=require('./records.cjs')
const lines=file=>require('node:readline').createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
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
async function aggregate(events,patterns,groups,decisions){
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
        if(isDelegationTool(v[0])){
          g.calls++
          const match=decisions.get(id+k)
          if(!match)g.unmatched++
          else if(match==='DENY')g.denied++
          else g.admitted++
        }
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
  if(!follow&&roots.every(f=>fs.lstatSync(f).isSymbolicLink()))throw Error('Root links skipped. Use --follow-symlinks only for trusted paths.')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tokenbrake-'))
  const groups=new Map(),visited=new Set(),now=Date.now()
  const stats={logs:0,failed:0,skipped:0,links:0,undated:0,cached:0}
  const events=partition(dir,'events'),patterns=partition(dir,'patterns')
  try{
    for(const root of roots)for(const file of files(root,stats,follow,visited)){
      stats.logs++
      try{
        for await(const a of records(file,{cache,names},stats)){
          const [id,t,project,msg,values,tools]=a
          if(t===null)stats.undated++
          if(!all&&(t===null||t>now||now-t>days*86400000))continue
          if(!groups.has(id))groups.set(id,{id,project:'—',first:null,last:null,messages:0,input:0,output:0,read:0,write:0,calls:0,unmatched:0,denied:0,admitted:0,delegationRepeats:0,toolRepeats:0,patterns:[]})
          const g=groups.get(id)
          if(project&&g.project==='—')g.project=names?project:project.slice(0,8)
          if(t!==null){g.first=Math.min(t,g.first??t);g.last=Math.max(t,g.last??t)}
          if(msg)events.add(msg,[id,'m',msg,values])
          for(const [k,name,fingerprint] of tools)events.add(k,[id,'t',k,[name,fingerprint]])
        }
      }catch(e){
        if(['ENOSPC','ENOMEM'].includes(e.code))throw e
        stats.failed++
        console.error('Partial scan:',file,e.code||'invalid record')
      }
    }
    const decisions=demo?new Map():require('./history.cjs').coverage(all?99999:days)
    await aggregate(events,patterns,groups,decisions)
    const rows=Array.from(groups.values(),g=>({...g,total:g.input+g.output+g.read+g.write,repeats:g.delegationRepeats+g.toolRepeats,over:decide(g.calls,limit).over})).sort((a,b)=>b.total-a.total)
    if(!rows.length)throw Error('No matching sessions. Try --all for undated logs. '+JSON.stringify(stats))
    return {rows,days,all:!!all,demo,limit,...stats}
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
module.exports={audit,normalize,desktop}
