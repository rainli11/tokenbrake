const { isDelegationTool, cap } = require('./policy.cjs')
function hook(raw, limit, matched = false) {
  let event
  try {
    event = JSON.parse(raw)
  } catch {}
  if ((!matched || typeof event?.tool_name === 'string') && !isDelegationTool(event?.tool_name))
    return
  try {
    if (event?.hook_event_name && event.hook_event_name !== 'PreToolUse') throw Error()
    if (![event?.session_id, event?.tool_use_id].every((v) => typeof v === 'string' && v))
      throw Error()
    const n = cap(limit)
    const reason = require('./history.cjs').record(event, n)
    if (!reason) return
    return require('./decisions.cjs').explain(reason)
  } catch (e) {
    return require('./decisions.cjs').explain(e.code === 'BUSY' ? 'BUSY' : 'VERIFY')
  }
}
module.exports = hook
