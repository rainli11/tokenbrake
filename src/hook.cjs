const {isDelegationTool,cap}=require('./policy.cjs')
const {reserve}=require('./state.cjs')
function hook(raw,limit,dir,matched=false){
  let event
  try{event=JSON.parse(raw)}catch{}
  if(typeof event?.tool_name==='string'&&!isDelegationTool(event.tool_name))return
  if(!matched&&!isDelegationTool(event?.tool_name))return
  try{
    if(event?.hook_event_name&&event.hook_event_name!=='PreToolUse')throw Error()
    if(![event?.session_id,event?.tool_use_id].every(v=>typeof v==='string'&&v))throw Error()
    const n=cap(limit)
    const reason=dir?(reserve(event,n,dir)?null:'session'):require('./history.cjs').record(event,n)
    if(!reason)return
    return 'Delegation limit reached ('+reason+'). Continue without delegation or ask the user for help.'
  }catch{return 'TokenBrake could not verify delegation. Ask the user to run doctor.'}
}
module.exports=hook
