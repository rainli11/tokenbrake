const {isDelegationTool,cap}=require('./policy.cjs')
const {reserve}=require('./state.cjs')
function hook(raw,limit,dir,matched=false){
  let event
  try{event=JSON.parse(raw)}catch{}
  if(typeof event?.tool_name==='string'&&!isDelegationTool(event.tool_name))return
  if(!matched&&!isDelegationTool(event?.tool_name))return
  try{
    if(![event?.session_id,event?.tool_use_id].every(v=>typeof v==='string'&&v))throw Error()
    if(reserve(event,cap(limit),dir))return
    return 'Delegation limit reached. Continue without delegation or ask the user for help.'
  }catch{return 'TokenBrake could not verify delegation. Ask the user to run doctor.'}
}
module.exports=hook
