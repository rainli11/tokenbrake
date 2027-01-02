const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
const { sessionKey: key, isDelegationTool, decide } = require('./policy.cjs')

const { projects, desktop, files } = require('./discovery.cjs')
const { records, normalize } = require('./records.cjs')
const lines = (file) =>
  require('node:readline').createInterface({
    input: fs.createReadStream(file),
    crlfDelay: Infinity,
  })
// Partition by identity, not session. Even a single long session can span all shards.
function partition(dir, prefix) {
  const buffers = new Map()
  function flush(i) {
    const str = buffers.get(i)
    if (str) fs.appendFileSync(path.join(dir, prefix + i), str, { mode: 0o600 })
    buffers.set(i, '')
  }
  return {
    add(identity, row) {
      const i = parseInt(identity.slice(0, 2), 16) % 64
      buffers.set(i, (buffers.get(i) || '') + JSON.stringify(row) + '\n')
      if (buffers.get(i).length >= 32768) flush(i)
    },
    *parts() {
      for (const i of buffers.keys()) {
        flush(i)
        yield path.join(dir, prefix + i)
      }
    },
  }
}
async function aggregate(events, patterns, groups, decisions, rates, daily, progress) {
  for (const file of events.parts()) {
    progress?.()
    const seen = new Map()
    for await (const line of lines(file)) {
      const [id, type, k, v, model, date] = JSON.parse(line),
        identity = type === 'm' ? date + k : id + type + k,
        g = groups.get(id)
      if (seen.size >= 100000 && !seen.has(identity))
        throw Error('Audit partition too large. Narrow the window or select a project.')
      const prev = seen.get(identity)
      if (type === 'm') {
        if (!prev) {
          g.messages++
          if (!rates.has(model)) g.unpriced++
        }
        const owner = prev?.owner || g
        const counters = prev?.counters || [0, 0, 0, 0]
        for (const [i, name] of ['input', 'output', 'read', 'write'].entries()) {
          if (v[i] > counters[i]) {
            const delta = v[i] - counters[i]
            owner[name] += delta
            counters[i] = v[i]
            const usd = rates.has(model) ? (delta * rates.get(model)[i]) / 1e6 : 0
            owner.estimatedUSD += usd
            const bucket = (daily[date] ??= { tokens: 0, estimatedUSD: 0 })
            bucket.tokens += delta
            bucket.estimatedUSD += usd
          }
        }
        seen.set(identity, { owner, counters })
      } else if (!prev) {
        seen.set(identity, true)
        if (isDelegationTool(v[0])) {
          g.calls++
          const match = decisions.get(id + k)
          if (!match) g.unmatched++
          else if (match === 'DENY') g.denied++
          else g.admitted++
        }
        if (v[1]) patterns.add(v[1], [id, ...v])
      }
    }
  }
  for (const file of patterns.parts()) {
    progress?.()
    const counts = new Map()
    for await (const line of lines(file)) {
      if (counts.size >= 100000 && !counts.has(line))
        throw Error('Too many distinct tool inputs. Narrow the audit window.')
      counts.set(line, (counts.get(line) || 0) + 1)
    }
    for (const [line, n] of counts) {
      if (n < 2) continue
      const [id, name, k] = JSON.parse(line),
        g = groups.get(id)
      g[isDelegationTool(name) ? 'delegationRepeats' : 'toolRepeats'] += n - 1
      g.patterns.push({ name, hash: k.slice(0, 8), n })
      g.patterns.sort((a, b) => b.n - a.n)
      if (g.patterns.length > 10) g.patterns.pop()
    }
  }
}
async function audit(source, options = {}) {
  const { days = 30, limit = 2, follow = false, names = false, cache = false } = options
  if (options.overview) require('./records.cjs').useTemporaryKey()
  const demo = source === '--demo',
    all = demo || options.all
  const budget = require('./budget.cjs')
  const limits = demo ? {} : budget.readOnly(!options.overview),
    day = budget.clock(limits)
  const roots = demo
    ? [path.join(__dirname, '../example.jsonl')]
    : source === '--desktop'
      ? desktop()
      : [source || projects]
  if (!roots.length || !roots.some((f) => fs.existsSync(f)))
    throw Error('No logs found. Pass a JSONL path, --desktop or --demo.')
  if (!follow && roots.every((f) => fs.lstatSync(f).isSymbolicLink()))
    throw Error('Root links skipped. Use --follow-symlinks only for trusted paths.')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenbrake-'))
  const groups = new Map(),
    visited = new Set(),
    now = Date.now()
  const stats = {
    logs: 0,
    failed: 0,
    skipped: 0,
    links: 0,
    undated: 0,
    cached: 0,
    assistantShapes: 0,
    shapeGaps: 0,
  }
  const events = partition(dir, 'events'),
    patterns = partition(dir, 'patterns')
  try {
    for (const root of roots)
      for (const file of files(root, stats, follow, visited)) {
        stats.logs++
        options.progress?.(stats.logs)
        try {
          for await (const a of records(file, { cache, names }, stats)) {
            options.progress?.()
            const [id, t, project, msg, values, tools, model] = a
            if (t === null) stats.undated++
            if (!all && (t === null || t > now || now - t > days * 86400000)) continue
            if (!groups.has(id) && groups.size >= 50000)
              throw Error('Audit exceeds 50,000 sessions. Narrow the window or select a project.')
            if (!groups.has(id))
              groups.set(id, {
                id,
                project: '—',
                first: null,
                last: null,
                messages: 0,
                unpriced: 0,
                estimatedUSD: 0,
                input: 0,
                output: 0,
                read: 0,
                write: 0,
                calls: 0,
                unmatched: 0,
                denied: 0,
                admitted: 0,
                delegationRepeats: 0,
                toolRepeats: 0,
                patterns: [],
              })
            const g = groups.get(id)
            if (project && g.project === '—') g.project = names ? project : project.slice(0, 8)
            if (t !== null) {
              g.first = Math.min(t, g.first ?? t)
              g.last = Math.max(t, g.last ?? t)
            }
            if (msg)
              events.add(msg, [
                id,
                'm',
                msg,
                values,
                model,
                t === null ? 'undated' : new Date(day(t) * 86400000).toISOString().slice(0, 10),
              ])
            for (const [k, name, fingerprint] of tools)
              events.add(k, [id, 't', k, [name, fingerprint]])
          }
        } catch (e) {
          if (
            ![
              'EACCES',
              'EPERM',
              'EIO',
              'ENOENT',
              'ESTALE',
              'EISDIR',
              'EBUSY',
              'EMFILE',
              'ENFILE',
            ].includes(e.code)
          )
            throw e
          stats.failed++
          console.error('Partial scan:', file, e.code || 'invalid record')
        }
      }
    let decisions = new Map()
    stats.historyStatus = demo
      ? 'demo'
      : !require('./db.cjs').supported()
        ? 'unsupported'
        : !fs.existsSync(require('./db.cjs').file)
          ? 'missing'
          : 'available'
    if (stats.historyStatus === 'missing') {
      try {
        require('./db.cjs').assertLedgerPresent()
      } catch (e) {
        stats.historyStatus = 'lost'
        console.error(e.message)
      }
    }
    if (stats.historyStatus === 'available') {
      try {
        decisions = require('./history.cjs').coverage(all ? 99999 : days)
      } catch (e) {
        stats.historyStatus = e.code === 'BUSY' ? 'busy' : 'unreadable'
        console.error(
          e.code === 'BUSY' ? e.message : 'No decision history available. Check doctor.',
        )
      }
    }
    stats.historyUnavailable = stats.historyStatus !== 'available'
    const daily = {}
    if (stats.shapeGaps)
      console.error(
        'Transcript shape gaps:',
        stats.shapeGaps,
        'assistant records. Usage may be incomplete.',
      )
    const prices = demo
      ? (options.demoPrices ?? { 'demo-model': [3, 15, 0.3, 3.75] })
      : limits.prices || {}
    const rates = new Map(Object.entries(prices).map(([model, values]) => [key(model), values]))
    await aggregate(events, patterns, groups, decisions, rates, daily, options.progress)
    const rows = Array.from(groups.values(), (g) => ({
      ...g,
      ...(stats.historyUnavailable ? { admitted: null, denied: null, unmatched: null } : {}),
      total: g.input + g.output + g.read + g.write,
      repeats: g.delegationRepeats + g.toolRepeats,
      over: decide(g.calls, limit).over,
    })).sort((a, b) => b.total - a.total)
    if (!rows.length)
      throw Error('No matching sessions. Try --all for undated logs. ' + JSON.stringify(stats))
    const dates = Object.keys(daily)
      .filter((d) => d !== 'undated')
      .sort()
    const recent = dates.slice(-7)
    const avg = recent.reduce((n, d) => n + daily[d].tokens, 0) / (recent.length || 1)
    const alerts = dates.filter(
      (d, i) =>
        i >= 3 &&
        daily[d].tokens >
          (2 * dates.slice(Math.max(0, i - 7), i).reduce((n, k) => n + daily[k].tokens, 0)) /
            Math.min(i, 7),
    )
    const unpriced = rows.reduce((n, r) => n + r.unpriced, 0)
    const forecastUSD =
      unpriced || !recent.length
        ? null
        : (recent.reduce((n, d) => n + daily[d].estimatedUSD, 0) / recent.length) * 30
    return {
      rows,
      daily,
      alerts,
      unpriced,
      forecastUSD,
      avg,
      days,
      all: !!all,
      demo,
      limit,
      ...stats,
      fingerprintUnavailable: require('./records.cjs').fingerprintUnavailable(),
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
module.exports = { audit, normalize, desktop }
