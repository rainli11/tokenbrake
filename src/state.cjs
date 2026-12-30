const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {hash,sessionKey,decide,cap}=require('./policy.cjs')
const home=process.env.BRAKE_HOME||path.join(require('node:os').homedir(),'.tokenbrake')
const root=path.join(home,'sessions')
const valid=k=>/^[0-9a-f]{16}$/.test(k)
const mkdir=d=>fs.mkdirSync(d,{recursive:true,mode:0o700})
function verify(dir){
  if(fs.lstatSync(dir).isSymbolicLink())throw Error('Linked state directory')
  const version=path.join(dir,'version')
  if(fs.existsSync(version)&&fs.readFileSync(version,'utf8')!=='2')throw Error('Unsupported state version')
}
function publish(target,value){
  const tmp=target+'.'+randomUUID()
  fs.writeFileSync(tmp,value,{flag:'wx',mode:0o600})
  try{fs.linkSync(tmp,target);return true}
  catch(e){if(e.code!=='EEXIST')throw e;return false}
  finally{fs.unlinkSync(tmp)}
}
function reserve(event,base,folder=root){
  const dir=path.join(folder,sessionKey(event.session_id))
  mkdir(dir)
  verify(dir)
  const version=path.join(dir,'version')
  if(!fs.existsSync(version))publish(version,'2')
  const extra=fs.readdirSync(dir).filter(n=>n.startsWith('extra-')).length
  const token=hash(event.tool_use_id)
  for(let i=1;!decide(i,base,extra).over;i++){
    const slot=path.join(dir,'slot-'+i)
    if(!fs.existsSync(slot)&&publish(slot,token))return true
    if(fs.readFileSync(slot,'utf8')===token)return true
  }
  // 256 fixed buckets bound disk growth. Occupied buckets are a lower bound.
  const bucket=path.join(dir,'deny-'+token.slice(0,2))
  if(!fs.existsSync(bucket))publish(bucket,'')
  return false
}
function list(){
  if(!fs.existsSync(root))return []
  return fs.readdirSync(root).filter(valid).map(session=>{
    const dir=path.join(root,session)
    verify(dir)
    const files=fs.readdirSync(dir)
    const count=p=>files.filter(n=>n.startsWith(p)).length
    return {session,used:count('slot-'),extra:count('extra-'),deniedMin:Math.max(count('blocked-'),count('deny-')),updated:fs.statSync(dir).mtime.toISOString()}
  }).sort((a,b)=>b.updated.localeCompare(a.updated))
}
async function grant(key,value){
  const n=cap(value)
  if(!value||!valid(key)||!list().some(r=>r.session===key))throw Error('Use grant <session> <1-99>')
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Grant requires a human at an interactive terminal')
  const rl=require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout})
  try{
    if(await rl.question('Add '+n+' slots to '+key+'? Type GRANT: ')!=='GRANT')throw Error('Cancelled')
    for(let i=0;i<n;i++)fs.writeFileSync(path.join(root,key,'extra-'+randomUUID()),'',{flag:'wx'})
  }finally{rl.close()}
}
function clean(days,apply){
  for(const row of list()){
    if(Date.now()-Date.parse(row.updated)<days*86400000)continue
    console.log(apply?'Removing':'Would remove',row.session)
    if(!apply)continue
    const dir=path.join(root,row.session)
    const files=fs.readdirSync(dir)
    if(files.some(n=>! /^(version|slot-\d+|deny-[a-f0-9]{2}|blocked-[a-f0-9]{64}|extra-[a-f0-9-]{36})$/.test(n)))throw Error('Unexpected state files')
    for(const n of files)fs.unlinkSync(path.join(dir,n))
    fs.rmdirSync(dir)
  }
}
module.exports={reserve,list,grant,clean,home,root,mkdir}
