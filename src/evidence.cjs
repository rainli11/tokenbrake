const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
const { lines } = require('./lines.cjs')
const { isDelegationTool, sessionKey } = require('./policy.cjs')
const { coverage } = require('./history.cjs')

async function reconcile(file) {
  const decisions = coverage(1)
  const now = Date.now()
  const seen = new Set(),
    candidates = new Set()
  let matched = 0,
    unmatched = 0,
    skipped = 0
  for await (const line of lines(file)) {
    if (line === null) {
      skipped++
      continue
    }
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      skipped++
      continue
    }
    if (row?.type !== 'assistant') continue
    const age = now - Date.parse(row.timestamp)
    if (!Number.isFinite(age) || typeof row.sessionId !== 'string') {
      skipped++
      continue
    }
    if (age < 0 || age > 86400000 || !Array.isArray(row.message?.content)) continue
    for (const item of row.message.content) {
      if (item?.type !== 'tool_use' || typeof item.name !== 'string') continue
      if (!isDelegationTool(item.name)) {
        if (/agent|task|delegat|workflow/i.test(item.name) && candidates.size < 20)
          candidates.add(item.name.replace(/[^a-z0-9_.-]/gi, '_').slice(0, 64))
        continue
      }
      if (typeof item.id !== 'string') {
        skipped++
        continue
      }
      const id = sessionKey(row.sessionId) + sessionKey(item.id)
      if (seen.has(id)) continue
      seen.add(id)
      if (decisions.has(id)) matched++
      else unmatched++
    }
  }
  return { matched, unmatched, skipped, possibleDrift: [...candidates] }
}

function probe() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenbrake-probe-'))
  try {
    const runs = []
    for (let i = 0; i < 2; i++) {
      const start = performance.now()
      const r = require('node:child_process').spawnSync(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          path.resolve(__dirname, '../cli.cjs'),
          'hook',
          '1',
          '--tokenbrake-v2',
        ],
        {
          env: { ...process.env, BRAKE_HOME: home },
          encoding: 'utf8',
          timeout: 4000,
          input: JSON.stringify({
            session_id: 'probe',
            tool_name: 'Agent',
            tool_use_id: String(i),
          }),
        },
      )
      const ms = Math.round(performance.now() - start)
      let valid = r.stdout === ''
      if (i === 1) {
        valid = false
        try {
          const response = JSON.parse(r.stdout).hookSpecificOutput
          valid =
            response.permissionDecision === 'deny' &&
            response.permissionDecisionReason.includes('LIMIT_REACHED')
        } catch {}
      }
      runs.push({
        ms,
        exit: r.status,
        error: r.error?.code,
        stderrBytes: Buffer.byteLength(r.stderr || ''),
        valid: valid && r.status === 0 && !r.stderr,
      })
    }
    return runs
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}
module.exports = { probe, reconcile }
