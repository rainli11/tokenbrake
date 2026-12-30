const fs=require('node:fs')
module.exports=function(action,cap='2',cli){
  if(!/^[1-9][0-9]?$/.test(cap))throw Error('Choose a limit from 1 to 99')
  const file='.claude/settings.local.json', marker=' --tokenbrake-v1'
  cli=cli.replaceAll('\\','/')
  if(/["$%!`\r\n]/.test(cli))throw Error('Use a simple installation path')
  for(const entry of ['.claude',file]){
    if(fs.lstatSync(entry,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Refusing to edit linked settings')
  }
  const original=fs.existsSync(file)?fs.readFileSync(file,'utf8'):null
  const settings=original===null?{}:JSON.parse(original.replace(/^\uFEFF/,''))
  const object=x=>x&&typeof x==='object'&&!Array.isArray(x)
  if(!object(settings)||('hooks' in settings&&!object(settings.hooks)))throw Error('Invalid settings')
  settings.hooks??={}
  const list=settings.hooks.PreToolUse===undefined?[]:settings.hooks.PreToolUse
  if(!Array.isArray(list))throw Error('Invalid PreToolUse settings')
  const next=[]
  for(const entry of list){
    if(entry.matcher!=='^(Agent|Task)$'||!Array.isArray(entry.hooks)){next.push(entry);continue}
    const hooks=entry.hooks.filter(h=>!(h.type==='command'&&h.command?.endsWith(marker)))
    if(hooks.length===entry.hooks.length)next.push(entry)
    else if(hooks.length)next.push({...entry,hooks})
  }
  if(action==='install'){
    next.push({matcher:'^(Agent|Task)$',hooks:[{type:'command',command:'node "'+cli+'" hook '+cap+marker}]})
  }else if(JSON.stringify(next)===JSON.stringify(list))return console.log('Already removed')
  if(next.length)settings.hooks.PreToolUse=next
  else delete settings.hooks.PreToolUse
  if(!Object.keys(settings.hooks).length)delete settings.hooks
  const output=JSON.stringify(settings,null,2)+'\n'
  if(output===original)return console.log('Already installed')
  fs.mkdirSync('.claude',{recursive:true})
  const tmp=file+'.'+require('node:crypto').randomUUID()
  fs.writeFileSync(tmp,output,{flag:'wx',mode:0o600})
  try{
    if((fs.existsSync(file)?fs.readFileSync(file,'utf8'):null)!==original)throw Error('Settings changed. Retry.')
    fs.renameSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
  console.log(action+' complete. Restart Claude Code and verify /hooks.')
}
