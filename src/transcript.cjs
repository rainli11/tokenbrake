const { sessionKey } = require('./policy.cjs')
const fields = [
  'input_tokens',
  'output_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
]
function normalizeMessage(row) {
  if (row?.type !== 'assistant') return
  const m = row.message
  const ts = Date.parse(row.timestamp)
  const id = typeof m?.id === 'string' && m.id ? sessionKey(m.id) : null
  const values = fields.map((field) => {
    const n = m?.usage?.[field]
    return Number.isSafeInteger(n) && n > 0 ? n : 0
  })
  return { id, ts, values, model: m?.model, usage: !!m?.usage }
}
module.exports = { fields, normalizeMessage }
