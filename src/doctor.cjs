const fs=require('node:fs'),path=require('node:path')
const {locate,parse,owned,config,matcher}=require('./settings.cjs')
const {mkdir,root}=require('./state.cjs')
const hook=require('./hook.cjs')
const {projects}=require('./discovery.cjs')
function doctor(project){
  let ok=true,installedCap
  const limits=require('./budget.cjs').load()
  console.log('Optional limits:',Object.keys(limits).join(', ')||'none')
  if(process.platform==='win32')console.log('Desktop project directories:',require('./discovery.cjs').desktop().length,'(scan --desktop)')
  console.log('Node',process.version,process.execPath)
  console.log(fs.existsSync(projects)?'Found logs directory':'Missing logs directory',projects)
  try{
    const file=locate(project)
    const obj=parse(fs.readFileSync(file,'utf8'),file)
    const entries=(obj.hooks?.PreToolUse||[]).flatMap(e=>(e.hooks||[]).filter(owned).map(h=>({e,h})))
    const {e,h}=entries[0]||{}
    const n=h?.command.match(/ hook (\d+) /)?.[1]
    if(obj.disableAllHooks||entries.length!==1||e.matcher!==matcher||!n||h.command!==config(n).hooks[0].command||h.async)throw Error('Missing, disabled, duplicate or stale handler. Reinstall and check /hooks.')
    installedCap=Number(n)
    console.log('OK Project hook, cap',n)
  }catch(e){ok=false;console.error(e.message)}
  const {read,journal,projectKey}=require('./history.cjs')
  const recent=read(30)
  const projectId=projectKey(project)
  const last=recent.filter(r=>r.project===projectId).at(-1)
  if(!last)console.warn('No recorded decisions for this project in 30 days')
  else if(last.cap!==installedCap||last.policy!==require('./policy.cjs').sessionKey(JSON.stringify(limits)))
    console.warn('Policy differs from last recorded project decision')
  if(!recent.length&&fs.existsSync(root)&&fs.readdirSync(root).some(n=>/^[a-f0-9]{16}$/.test(n)))
    console.warn('Existing state but no recent history. Check retention or upgrades.')
  console.log('Last local decision (30d):',recent.length?new Date(recent.at(-1).time).toISOString():'none')
  if(fs.existsSync(path.join(journal,'active.lock'))||fs.existsSync(path.join(journal,'incomplete'))){
    ok=false;console.error('Active lock or incomplete history. Check state before resuming.')
  }
  mkdir(root)
  const sessions=new Set(fs.readdirSync(root))
  const missing=new Set(recent.filter(r=>r.decision==='ALLOW'&&!sessions.has(r.session)).map(r=>r.session))
  if(missing.size)console.warn('Missing session directories (possibly cleaned):',missing.size)
  const d=fs.mkdtempSync(path.join(root,'doctor-'))
  try{
    const source=path.join(d,'probe')
    fs.writeFileSync(source,'')
    try{fs.linkSync(source,source+'.link')}
    catch(e){throw Error('Hard links unavailable: '+e.code+'. Use a local hard-link-capable BRAKE_HOME.')}
    const probe=(id,name='Agent')=>hook(JSON.stringify({tool_name:name,session_id:'test',tool_use_id:id}),1,d,true)
    if(probe('one')||!probe('two')?.startsWith('Delegation limit')||probe('three','Read'))throw Error('Synthetic policy test failed')
    console.log('OK State, synthetic block and passthrough. Live client unverified.')
  }finally{fs.rmSync(d,{recursive:true})}
  if(!ok)process.exitCode=1
}
module.exports={doctor,projects}
