#!/usr/bin/env node
const [command,...args]=process.argv.slice(2)
if(command==='hook'){
  let reason
  try{
    const matched=args.includes('--tokenbrake-v1')||args.includes('--tokenbrake-v2')
    reason=require('./src/hook.cjs')(require('node:fs').readFileSync(0,'utf8'),args[0],undefined,matched)
  }catch{reason='TokenBrake hook unavailable. Run doctor.'}
  if(reason)console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}}))
}else{
  Promise.resolve().then(()=>require('./src/cli.cjs')(command,args)).catch(e=>{args.includes('--json')?console.log(JSON.stringify({error:e.message})):console.error(e.message);process.exitCode=1})
}
