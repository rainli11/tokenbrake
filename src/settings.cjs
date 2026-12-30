const fs=require('node:fs'),path=require('node:path')
const {cap,sessionKey}=require('./policy.cjs')
const {home,mkdir}=require('./state.cjs')
const matcher='^(Agent|Task)$'
const cli=path.resolve(__dirname,'../cli.cjs')
function config(limit){
  const paths=[process.execPath,cli].map(p=>p.replaceAll('\\','/'))
  if(paths.some(p=>/["$%!`\r\n]/.test(p)))throw Error('Use a simple installation path')
  const command='"'+paths[0]+'" "'+paths[1]+'" hook '+cap(limit)+' --tokenbrake-v2 || exit 2'
  return {matcher,hooks:[{type:'command',command}]}
}
function locate(project){
  let dir=path.resolve(project||'.')
  if(!project){
    while(!fs.existsSync(path.join(dir,'.git'))){
      if(dir===path.dirname(dir))throw Error('No Git root. Specify --project <folder>')
      dir=path.dirname(dir)
    }
  }
  if(!fs.statSync(dir).isDirectory())throw Error('Invalid project directory')
  const file=path.join(fs.realpathSync(dir),'.claude','settings.local.json')
  for(const p of [path.dirname(file),file]){
    if(fs.lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Refusing to edit linked settings')
  }
  return file
}
function parse(raw,file){
  let obj
  try{obj=JSON.parse((raw??'{}').replace(/^\uFEFF/,''))}
  catch{throw Error(file+': invalid JSON. Comments are unsupported. No changes made.')}
  const valid=x=>x&&typeof x==='object'&&!Array.isArray(x)
  if(!valid(obj)||('hooks' in obj&&!valid(obj.hooks))||
    (obj.hooks&&'PreToolUse' in obj.hooks&&!Array.isArray(obj.hooks.PreToolUse)))throw Error(file+': invalid hooks structure')
  return obj
}
const owned=h=>h?.type==='command'&&typeof h.command==='string'&&/(?:^|\s)--tokenbrake-v[12](?:\s|$)/.test(h.command)
function plan(raw,file,action,limit){
  const settings=parse(raw,file),next=[],removed=[]
  settings.hooks??={}
  for(const entry of settings.hooks.PreToolUse||[]){
    if(!Array.isArray(entry?.hooks)){next.push(entry);continue}
    const keep=entry.hooks.filter(h=>!owned(h))
    if(keep.length===entry.hooks.length){next.push(entry);continue}
    removed.push(...entry.hooks.filter(owned))
    if(keep.length)next.push({...entry,hooks:keep})
  }
  if(action==='install')next.push(config(limit))
  else if(!removed.length)return raw
  if(next.length)settings.hooks.PreToolUse=next
  else delete settings.hooks.PreToolUse
  if(!Object.keys(settings.hooks).length)delete settings.hooks
  return JSON.stringify(settings,null,2)+'\n'
}
function edit(action,limit,project,dry){
  const file=locate(project),read=()=>fs.existsSync(file)?fs.readFileSync(file,'utf8'):null
  const raw=read(),folder=path.join(home,'backups',sessionKey(file))
  const latest=fs.existsSync(folder)&&fs.readdirSync(folder).filter(n=>/^\d+-[a-f0-9-]+\.bak$/.test(n)).sort().pop()
  let output
  if(action==='restore'){
    if(!latest)throw Error('No backup for '+file)
    output=fs.readFileSync(path.join(folder,latest),'utf8')
    parse(output,file)
  }else output=plan(raw,file,action,limit)
  if(output===raw)return console.log('No changes:',file)
  console.log(file,action==='restore'?'Restore full settings from '+latest:
    '\n- Previous TokenBrake handlers: '+(raw?.match(/--tokenbrake-v[12]/g)?.length||0)+'\n+ '+(action==='install'?config(limit).hooks[0].command:'No TokenBrake handler'))
  if(dry)return
  mkdir(path.dirname(file))
  mkdir(folder)
  const tmp=file+'.'+require('node:crypto').randomUUID()
  fs.writeFileSync(tmp,output,{flag:'wx',mode:0o600})
  try{
    if(raw!==null){
      const backup=path.join(folder,Date.now()+'-'+require('node:crypto').randomUUID()+'.bak')
      fs.writeFileSync(backup,raw,{flag:'wx',mode:0o600})
      console.log('Backup:',backup)
    }
    if(locate(project)!==file||read()!==raw)throw Error('Settings changed. Retry.')
    fs.renameSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
  console.log('Restart Claude Code and check /hooks.')
}
module.exports={config,locate,parse,owned,plan,edit,matcher}
