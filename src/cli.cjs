const fs=require('node:fs'),path=require('node:path')
const {cap}=require('./policy.cjs')
const state=require('./state.cjs'), settings=require('./settings.cjs')
const {doctor}=require('./doctor.cjs')
const help=`TokenBrake • Agent/Task limits and optional observed-usage cutoffs
  scan [path | --desktop | --demo] [days] [--all] [--cap N] [--names] [--cache] [--follow-symlinks]
  replay <path> [cap] [--days N | --all]
  install [cap] | uninstall | restore (--original | --id FILE) | backups [--project DIR] [--dry-run]
  doctor [--project DIR] | config [cap] | status | grant <session> <1-99>
  limits | history [days] | clean [days] [--apply] | demo | help
Default cap 2 (1–99), window 30 days. Use --all for undated logs.`
function positive(v){
  if(!/^[1-9]\d{0,3}$/.test(String(v)))throw Error('Days must be 1–9999')
  return Number(v)
}
module.exports=async function main(cmd,args){
  if(!cmd||['help','--help','-h'].includes(cmd))return console.log(help)
  const opt={},pos=[]
  const allowed={
    scan:['--names','--all','--cache','--follow-symlinks','--days','--cap'],
    replay:['--days','--all','--cap','--cache','--follow-symlinks'],
    install:['--project','--dry-run'],uninstall:['--project','--dry-run'],restore:['--project','--dry-run','--id','--original'],backups:['--project'],
    doctor:['--project'],clean:['--apply']
  }
  for(let i=0;i<args.length;i++){
    const a=args[i]
    if(!a.startsWith('--')||['--demo','--desktop'].includes(a)){pos.push(a);continue}
    if(!allowed[cmd]?.includes(a))throw Error('Unexpected option '+a)
    opt[a]=true
    if(['--days','--cap','--project','--id'].includes(a)){
      if(!args[++i]||args[i].startsWith('--'))throw Error('Missing value for '+a)
      opt[a]=args[i]
    }
  }
  const [arg,value]=pos
  if(pos.length>({scan:2,replay:2,grant:2,config:1,install:1,clean:1,history:1}[cmd]||0))throw Error(help)
  if(cmd==='scan'||cmd==='replay'){
    const scan=cmd==='scan'
    if(!scan&&!arg)throw Error(help)
    const days=positive(opt['--days']??(scan?value:undefined)??30)
    const limit=cap(opt['--cap']??(scan?undefined:value))
    const result=await require('./audit.cjs').audit(arg,{days,limit,all:opt['--all'],names:opt['--names'],follow:opt['--follow-symlinks'],cache:opt['--cache']})
    const {rows,...stats}=result
    console.table(rows.slice(0,10).map(({id,messages,calls,over,total})=>({id,messages,calls,over,total})))
    console.log(JSON.stringify({...stats,sessions:rows.length,requests:rows.reduce((n,r)=>n+r.calls,0),over:rows.reduce((n,r)=>n+r.over,0)}))
    if(scan)require('./report.cjs').report(result)
    if(result.failed)process.exitCode=1
    return
  }
  if(opt['--id']&&opt['--original'])throw Error('Choose one backup')
  if(['install','uninstall','restore','backups'].includes(cmd))return settings.edit(cmd,arg,opt['--project'],opt['--dry-run'],opt['--original']?'original':opt['--id'])
  if(cmd==='config')return console.log(JSON.stringify({hooks:{PreToolUse:[settings.config(arg)]}},null,2))
  if(cmd==='doctor')return doctor(opt['--project'])
  if(cmd==='grant')return state.grant(arg,value)
  if(cmd==='clean')return state.clean(positive(arg??90),opt['--apply'])
  if(cmd==='limits'){
    const budget=require('./budget.cjs')
    console.log(budget.file,JSON.stringify(budget.load(),null,2))
    return
  }
  if(cmd==='history'){
    const rows=require('./history.cjs').read(positive(arg??7))
    console.table(rows.map(r=>({...r,time:new Date(r.time).toISOString()})))
    return
  }
  if(cmd==='status'){
    console.table(state.list())
    console.log('Counters only. Run doctor in the project to inspect installation.')
    return
  }
  if(cmd==='demo'){
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'brake-'))
    try{
      for(let i=1;i<=5;i++)console.log('Agent #'+i,state.reserve({session_id:'demo',tool_use_id:String(i)},2,dir)?'PASS':'BLOCKED')
    }finally{fs.rmSync(dir,{recursive:true})}
    return
  }
  throw Error(help)
}
