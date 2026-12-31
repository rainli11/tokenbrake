const { createHash } = require('node:crypto')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const sessionKey = (id) => hash(id).slice(0, 16)
const tools = Object.freeze(['Agent', 'Task'])
const matcher = '^(' + tools.join('|') + ')$'
const isDelegationTool = (name) => tools.includes(name)
function cap(value = 2) {
  if (!/^[1-9]\d?$/.test(String(value))) throw Error('Use an integer from 1 to 99')
  return Number(value)
}
function decide(requests, base, extra = 0) {
  const limit = cap(base) + extra
  return { limit, over: Math.max(0, requests - limit) }
}
module.exports = { tools, matcher, hash, sessionKey, isDelegationTool, cap, decide }
