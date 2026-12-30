#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const hash = x=>require('node:crypto').createHash('sha256').update(x).digest('hex')
const [action,arg,value] = process.argv.slice(2)
const home = process.env.BRAKE_HOME || path.join(os.homedir(),'.tokenbrake')
const root = path.join(home,'sessions')
const mkdir = p=>fs.mkdirSync(p,{recursive:true,mode:0o700})
const count = (dir,prefix)=>fs.readdirSync(dir).filter(n=>n.startsWith(prefix)).length
function limit(dir){
  return Number(process.argv[3] && action==="hook" ? process.argv[3] : 2)+count(dir,'extra-')
}
function check(event,base=root){
  if(!['Agent','Task'].includes(event.tool_name)) return
  if(!event.session_id || typeof event.session_id!=='string'||!event.tool_use_id || typeof event.tool_use_id!=='string') throw Error('Missing session_id or tool_use_id')
  const key=hash(event.session_id).slice(0,16), dir=path.join(base,key)
  mkdir(dir)
  const token=hash(event.tool_use_id), max=limit(dir)
  // Publish a fully written slot atomically so concurrent retries see the same ID.
  const pending=path.join(dir,'pending-'+require('node:crypto').randomUUID())
  fs.writeFileSync(pending,token,{flag:'wx',mode:0o600})
  try{
    for(let i=1;i<=max;i++){
      const slot=path.join(dir,'slot-'+i)
      try{fs.linkSync(pending,slot);return}
      catch(e){if(e.code!=='EEXIST')throw e}
      if(fs.readFileSync(slot,'utf8')===token)return
    }
  }finally{fs.unlinkSync(pending)}
  fs.writeFileSync(path.join(dir,'blocked-'+token),'')
  return 'TokenBrake: '+max+' Agent requests used. Do not retry or change settings. Continue without delegation or ask the user to grant more. Session '+key
}
function main(){
  if(action==='scan')return require('./scan.cjs')(arg,value)
  if(['install','uninstall'].includes(action))return require('./settings.cjs')(action,arg,__filename)

  if(action==='replay')return replay(arg,value)
  if(action==='hook'){
    let reason
    try{
      if(arg && !/^[1-9][0-9]?$/.test(arg))throw Error('Invalid cap')
      reason=check(JSON.parse(fs.readFileSync(0,'utf8')))}
    catch(e){reason='TokenBrake unavailable: '+(e.code||'invalid input')+' Check local state and hook input.'}
    if(reason) console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}}))
  }else if(action==='demo'){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brake-'))
    try{
      for(let i=1;i<=5;i++){
        const decision=check({session_id:'example',tool_name:'Agent',tool_use_id:String(i)},dir)
        console.log('Agent #'+i,decision?'BLOCKED':'PASS')
      }
    }finally{fs.rmSync(dir,{recursive:true})}
  }else if(action==='config'){
    const file=__filename.replaceAll('\\','/')
    if(/["$%!`\r\n]/.test(file))throw Error('Move cli.cjs to a simple path')
    console.log(JSON.stringify({hooks:{PreToolUse:[{matcher:'^(Agent|Task)$',hooks:[{type:'command',command:'node "'+file+'" hook 2 --tokenbrake-v1'}]}]}},null,2))
  }else if(action==='status'||action==='grant'){
    mkdir(root)
    if(action==='grant'){
      if(!/^[a-f0-9]{16}$/.test(arg||'')||!/^([1-9]|10)$/.test(value||''))throw Error('grant <session key> <1-10>')
      for(let i=0;i<Number(value);i++)fs.writeFileSync(path.join(root,arg,'extra-'+require('node:crypto').randomUUID()),'',{flag:'wx'})
    }
    const rows=fs.readdirSync(root).filter(n=>/^[a-f0-9]{16}$/.test(n)).map(session=>{
      const d=path.join(root,session)
      return {session,used:count(d,'slot-'),extra:count(d,"extra-"),denied:count(d,'blocked-'),updated:fs.statSync(d).mtime.toISOString()}
    })
    if(rows.length)console.table(rows.sort((a,b)=>b.updated.localeCompare(a.updated)))
    else console.log('No sessions yet.')
  }else console.log('node cli.cjs scan [file-or-dir] [days] | install [cap] | uninstall | demo | replay <session.jsonl> [cap] | config | status | grant <session> <1-10>')
}
Promise.resolve().then(main).catch(e=>{console.error(e.message);process.exitCode=1})
async function replay(file,cap=2){
  if(!file||!/^([1-9]|[1-9][0-9])$/.test(String(cap)))throw Error('replay <session.jsonl> [1-99]')
  const lines=require('node:readline').createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
  const groups=new Map()
  let skipped=0
  for await(const line of lines){
    if(!line.trim())continue
    let row
    try{row=JSON.parse(line)}catch{skipped++;continue}
    if(row?.type!=='assistant'||!Array.isArray(row.message?.content))continue
    const id=hash(String(row.sessionId||'unknown')).slice(0,16)
    if(!groups.has(id))groups.set(id,new Set())
    for(const item of row.message.content){
      if(item?.type==='tool_use'&&['Agent','Task'].includes(item.name)){
        if(item.id)groups.get(id).add(item.id)
        else skipped++
      }
    }
  }
  const rows=Array.from(groups,([session,ids])=>({session,requests:ids.size,cap:Number(cap),over:Math.max(0,ids.size-cap)}))
  if(rows.length)console.table(rows)
  console.log(JSON.stringify({sessions:rows.length,over:rows.reduce((n,r)=>n+r.over,0),skipped}))
}



