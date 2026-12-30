const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {hash,sessionKey,decide,cap}=require('./policy.cjs')
const home=process.env.BRAKE_HOME||path.join(require('node:os').homedir(),'.tokenbrake')
const root=path.join(home,'sessions')
const extraFile=/^extra-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const slotFile=/^slot-[1-9]\d*$/
const bucket=/^deny-[a-f0-9]{2}$/
const legacy=/^blocked-[a-f0-9]{64}$/
const temp=/^(?:version|slot-[1-9]\d*|deny-[a-f0-9]{2})\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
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
  finally{
    try{fs.unlinkSync(tmp)}
    catch(e){console.error('TokenBrake: deferred temporary file cleanup',e.code)}
  }
}
function reserve(event,base,folder=root){
  const dir=path.join(folder,sessionKey(event.session_id))
  mkdir(dir)
  verify(dir)
  const version=path.join(dir,'version')
  if(!fs.existsSync(version))publish(version,'2')
  const extra=fs.readdirSync(dir).filter(n=>extraFile.test(n)).length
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
function inspect(session,folder=root){
  if(!valid(session))throw Error('Invalid session')
  const dir=path.join(folder,session)
  verify(dir)
  const files=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()).map(e=>e.name)
  const count=re=>files.filter(n=>re.test(n)).length
  return {session,used:count(slotFile),extra:count(extraFile),legacyDenied:count(legacy),
    denialBuckets:count(bucket),pending:count(temp),updated:fs.statSync(dir).mtime.toISOString()}
}
function list(folder=root){
  if(!fs.existsSync(folder))return []
  const rows=[]
  for(const session of fs.readdirSync(folder).filter(valid)){
    try{rows.push(inspect(session,folder))}
    catch(e){console.error('Skipped',session,e.code||e.message)}
  }
  return rows.sort((a,b)=>b.updated.localeCompare(a.updated))
}
async function grant(key,value){
  const n=cap(value)
  if(!value||!valid(key)||!fs.existsSync(path.join(root,key)))throw Error('Use grant <session> <1-99>')
  inspect(key)
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Grant requires a human at an interactive terminal')
  const rl=require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout})
  try{
    if(await rl.question('Add '+n+' slots to '+key+'? Type GRANT: ')!=='GRANT')throw Error('Cancelled')
    for(let i=0;i<n;i++)fs.writeFileSync(path.join(root,key,'extra-'+randomUUID()),'',{flag:'wx',mode:0o600})
  }finally{rl.close()}
}
function clean(days,apply,folder=root){
  for(const row of list(folder)){
    if(Date.now()-Date.parse(row.updated)<days*86400000)continue
    try{
      const dir=path.join(folder,row.session)
      verify(dir)
      const files=fs.readdirSync(dir,{withFileTypes:true})
      if(files.some(f=>!f.isFile()||!(f.name==='version'||[temp,slotFile,bucket,legacy,extraFile].some(re=>re.test(f.name)))))
        throw Error('Unexpected state files')
      console.log(apply?'Removing':'Would remove',row.session)
      if(!apply)continue
      for(const f of files)fs.unlinkSync(path.join(dir,f.name))
      fs.rmdirSync(dir)
    }catch(e){console.error('Skipped',row.session,e.code||e.message)}
  }
}
module.exports={reserve,list,grant,clean,home,root,mkdir,inspect,publish}
