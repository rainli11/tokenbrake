const fs=require('node:fs'),path=require('node:path')
const hash=s=>require('node:crypto').createHash('sha256').update(s).digest('hex').slice(0,16)
function* files(p){
  const stat=fs.lstatSync(p)
  if(stat.isDirectory()){
    for(const name of fs.readdirSync(p))yield* files(path.join(p,name))
  }else if(stat.isFile()&&p.endsWith('.jsonl'))yield p
}
module.exports=async function(source=path.join(require('node:os').homedir(),'.claude','projects'),days='30'){
  if(!/^[1-9]\d{0,3}$/.test(days))throw Error('Days must be 1–9999')
  const demo=source==='--demo', now=Date.now(), groups=new Map(), seen=new Set(), usage=new Map()
  let skipped=0,logs=0
  if(demo)source=path.join(__dirname,'example.jsonl')
  for(const file of files(source)){
    logs++
    const lines=require('node:readline').createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
    for await(const line of lines){
      if(!line.trim())continue
      let r
      try{r=JSON.parse(line)}catch{skipped++;continue}
      if(r?.type!=='assistant')continue
      const t=Date.parse(r.timestamp), m=r.message
      if(!Number.isFinite(t)||!m?.id||!r.sessionId){skipped++;continue}
      if(!demo&&(now-t>Number(days)*86400000||t>now))continue
      const id=hash(String(r.sessionId))
      if(!groups.has(id))groups.set(id,{id,last:0,input:0,output:0,read:0,write:0,calls:0,repeats:0,keys:new Set()})
      const g=groups.get(id), u=m.usage
      const msg='m:'+id+':'+m.id
      g.last=Math.max(g.last,t)
      if(u){
        const prev=usage.get(msg)||{}
        usage.set(msg,prev)
        for(const [field,k] of Object.entries({input:'input_tokens',output:'output_tokens',read:'cache_read_input_tokens',write:'cache_creation_input_tokens'})){
          if(Number.isSafeInteger(u[k])&&u[k]>(prev[field]||0)){
            g[field]+=u[k]-(prev[field]||0)
            prev[field]=u[k]
          }
        }
      }
      if(Array.isArray(m.content))for(const item of m.content){
        if(item?.type!=='tool_use'||!item.id)continue
        const tool='t:'+id+':'+item.id
        if(seen.has(tool))continue
        seen.add(tool)
        if(['Agent','Task'].includes(item.name))g.calls++
        const key=hash(JSON.stringify([item.name,item.input]))
        if(g.keys.has(key))g.repeats++
        g.keys.add(key)
      }
    }
  }
  const rows=Array.from(groups.values(),({keys,...r})=>({...r,total:r.input+r.output+r.read+r.write})).sort((a,b)=>b.total-a.total)
  if(!rows.length)throw Error('No matching sessions. Files: '+logs+' · skipped: '+skipped)
  const out=demo&&!fs.existsSync('preview.html')?'preview.html':'tokenbrake-'+Date.now()+'.html'
  const html=fs.readFileSync(path.join(__dirname,'view.html'),'utf8').replace('DATA_HERE',JSON.stringify({rows,days:Number(days),logs,skipped,demo}))
  fs.writeFileSync(out,html,{mode:0o600,flag:'wx'})
  console.table(rows.slice(0,10))
  console.log(out,'· skipped:',skipped)
}
