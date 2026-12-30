const fs=require('node:fs'),path=require('node:path')
const {locate,parse,owned,config,matcher}=require('./settings.cjs')
const {mkdir,root}=require('./state.cjs')
const hook=require('./hook.cjs')
const projects=path.join(process.env.CLAUDE_CONFIG_DIR||path.join(require('node:os').homedir(),'.claude'),'projects')
function doctor(project){
  let ok=true
  if(process.platform==='win32')console.log('Desktop project directories:',require('./audit.cjs').desktop().length,'(scan --desktop)')
  console.log('Node',process.version,process.execPath)
  console.log(fs.existsSync(projects)?'Found logs directory':'Missing logs directory',projects)
  try{
    const file=locate(project)
    const obj=parse(fs.readFileSync(file,'utf8'),file)
    const entries=(obj.hooks?.PreToolUse||[]).flatMap(e=>(e.hooks||[]).filter(owned).map(h=>({e,h})))
    const {e,h}=entries[0]||{}
    const n=h?.command.match(/ hook (\d+) /)?.[1]
    if(obj.disableAllHooks||entries.length!==1||e.matcher!==matcher||!n||h.command!==config(n).hooks[0].command||h.async)throw Error('Missing, disabled, duplicate or stale handler. Reinstall and check /hooks.')
    console.log('OK Project hook, cap',n)
  }catch(e){ok=false;console.error(e.message)}
  mkdir(root)
  const d=fs.mkdtempSync(path.join(root,'doctor-'))
  try{
    const probe=(id,name='Agent')=>hook(JSON.stringify({tool_name:name,session_id:'test',tool_use_id:id}),1,d,true)
    if(probe('one')||!probe('two')?.startsWith('Delegation limit')||probe('three','Read'))throw Error('Synthetic policy test failed')
    console.log('OK State, synthetic block and passthrough. Live client unverified.')
  }finally{fs.rmSync(d,{recursive:true})}
  if(!ok)process.exitCode=1
}
module.exports={doctor,projects}
