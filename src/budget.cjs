const fs = require('node:fs'),
  path = require('node:path')
const { home } = require('./state.cjs')
const { sessionKey: key } = require('./policy.cjs')
const file = path.join(home, 'limits.json')
const DAY = 86400000,
  fields = [
    'input_tokens',
    'output_tokens',
    'cache_read_input_tokens',
    'cache_creation_input_tokens',
  ]
const positive = (v) => Number.isSafeInteger(v) && v > 0
function validate(obj) {
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw Error('Expected limits object')
  for (const [name, value] of Object.entries(obj)) {
    if (name === 'meteringErrorPolicy') {
      if (!['strict', 'warn'].includes(value)) throw Error('Use strict or warn')
    } else if (name === 'autoGC') {
      if (typeof value !== 'boolean') throw Error('autoGC must be boolean')
    } else if (name === 'burst') {
      if (
        !positive(value?.calls) ||
        !positive(value?.seconds) ||
        value.seconds > 86400 ||
        Object.keys(value).length !== 2
      )
        throw Error('Invalid burst policy')
    } else if (name === 'timezone') {
      if (typeof value !== 'string') throw Error('Invalid timezone')
      new Intl.DateTimeFormat('en', { timeZone: value })
    } else if (name === 'dailyReset') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('Use HH:MM')
    } else if (name === 'projectIds') {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.entries(value).some(
          ([p, id]) => !path.isAbsolute(p) || typeof id !== 'string' || !id.trim(),
        )
      )
        throw Error('Use absolute project paths mapped to IDs')
    } else if (name === 'prices') {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.values(value).some(
          (r) =>
            !Array.isArray(r) || r.length !== 4 || !r.every((n) => Number.isFinite(n) && n >= 0),
        )
      )
        throw Error('Prices require four nonnegative per-million rates per model')
    } else if (name === 'dailyEstimatedUSD') {
      if (!Number.isFinite(value) || value <= 0 || !Object.keys(obj.prices || {}).length)
        throw Error('USD limit needs prices and a positive threshold')
    } else if (
      !['globalDailyCalls', 'projectDailyCalls', 'dailyObservedTokens'].includes(name) ||
      !positive(value)
    )
      throw Error('Invalid limit: ' + name)
  }
  return obj
}
function load(resolvePending = true) {
  const raw = require('./limits-journal.cjs').readLimits(resolvePending)
  if (raw === null) return {}
  try {
    return validate(JSON.parse(raw.replace(/^\uFEFF/, '')))
  } catch {
    throw Object.assign(
      Error('Invalid limits.json. Check JSON, positive limits, timezone, reset and prices.'),
      { code: 'INVALID_LIMITS' },
    )
  }
}
function clock({ timezone = 'UTC', dailyReset = '00:00' } = {}) {
  const [h, m] = dailyReset.split(':').map(Number)
  if (timezone === 'UTC') return (t) => Math.floor((t - 60000 * (60 * h + m)) / DAY)
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  return (t) => {
    const o = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, Number(x.value)]))
    return Math.floor(Date.UTC(o.year, o.month - 1, o.day, o.hour - h, o.minute - m) / DAY)
  }
}
function price(values, rates) {
  return Array.isArray(rates) ? values.reduce((sum, n, i) => sum + n * rates[i], 0) / 1e6 : null
}
function readOnly(resolvePending = true) {
  try {
    return load(resolvePending)
  } catch (e) {
    console.error(e.message, 'Using UTC without prices or automatic cleanup.')
    return {}
  }
}
const BATCH = 4 * 1024 * 1024
function sourceKey(file) {
  const absolute = path.resolve(file)
  return key(process.platform === 'win32' ? absolute.toLowerCase() : absolute)
}
function observe(db, file, now, limits, reset = false, admission = false) {
  if (
    typeof file !== 'string' ||
    !path.isAbsolute(file) ||
    !file.endsWith('.jsonl') ||
    !fs.lstatSync(file).isFile()
  )
    throw Error('Missing transcript')
  const source = sourceKey(file),
    prev = db.prepare('SELECT * FROM cursors WHERE source=?').get(source)
  const fd = fs.openSync(file, 'r')
  try {
    const st = fs.fstatSync(fd),
      stamp = [st.dev, st.ino, st.birthtimeMs].join(':')
    function read(offset, size) {
      const buf = Buffer.alloc(size)
      if (fs.readSync(fd, buf, 0, size, offset) !== size) throw Error('Transcript changed')
      return buf
    }
    const tail = (end) => key(read(Math.max(0, end - 128), Math.min(end, 128)))
    let start = prev?.offset || 0
    const discard = prev?.stamp === 'discard:' + stamp
    if (
      reset ||
      (prev && ((prev.stamp !== stamp && !discard) || st.size < start || tail(start) !== prev.tail))
    )
      start = 0
    const day = clock(limits),
      today = day(now),
      messages = new Map(),
      issues = new Map()
    function issue(kind, position, date = today) {
      const k = date + kind
      const row = issues.get(k) || { kind, position, date, n: 0 }
      row.n++
      issues.set(k, row)
    }
    function parse(line, pos, final) {
      if (!line.trim()) return true
      let r
      try {
        r = JSON.parse(line)
      } catch {
        if (final) return false
        issue('invalid JSON', pos)
        return true
      }
      const m = r?.message
      if (r?.type !== 'assistant' || !m?.usage) return true
      const ts = Date.parse(r.timestamp)
      if (!Number.isFinite(ts) || typeof m.id !== 'string' || !m.id) {
        issue('missing timestamp or message ID', pos)
        return true
      }
      const date = day(ts),
        id = key(m.id),
        k = date + ':' + id
      const acc = messages.get(k) || { date, id, values: [0, 0, 0, 0], model: m.model }
      fields.forEach((k, i) => {
        const n = m.usage[k]
        if (positive(n)) acc.values[i] = Math.max(acc.values[i], n)
      })
      if (limits.prices && !Array.isArray(limits.prices?.[m.model]))
        issue('model missing price', pos, date)
      messages.set(k, acc)
      return true
    }
    // End batches at a record boundary. Grow only for a single long line.
    const chunkSize = admission ? 512 * 1024 : BATCH
    let buf = read(start, Math.min(st.size - start, chunkSize))
    if (admission && start + buf.length < st.size && !buf.includes(10)) {
      return {
        source,
        prev,
        stamp,
        offset: start,
        bytes: 0,
        more: true,
        deferred: true,
        issues: new Map(),
        partial: false,
      }
    }
    while (
      !discard &&
      start + buf.length < st.size &&
      !buf.includes(10) &&
      buf.length < 64 * 1024 * 1024
    )
      buf = read(start, Math.min(st.size - start, buf.length * 2))
    let i = 0,
      partial = false
    if (discard && start) i = buf.indexOf(10) + 1
    if (!i && ((discard && start) || start + buf.length < st.size) && !buf.includes(10)) {
      issue('oversized line', start)
      const offset = start + buf.length
      return {
        source,
        prev,
        stamp: 'discard:' + stamp,
        offset,
        tail: tail(offset),
        messages,
        issues,
        today,
        reset,
        more: offset < st.size,
        bytes: buf.length,
      }
    }
    while (i < buf.length && messages.size < (admission ? 256 : 2048)) {
      const end = buf.indexOf(10, i)
      if (end < 0) {
        if (start + buf.length === st.size) {
          if (parse(buf.toString('utf8', i), start + i, true)) i = buf.length
          else partial = true
        }
        break
      }
      parse(buf.toString('utf8', i, end), start + i, false)
      i = end + 1
    }
    const offset = start + i
    return {
      messages,
      source,
      prev,
      stamp,
      offset,
      tail: tail(offset),
      bytes: i,
      issues,
      today,
      reset,
      partial,
      more: !partial && offset < st.size,
    }
  } finally {
    fs.closeSync(fd)
  }
}
function volume(db, day) {
  return db.prepare('SELECT * FROM volume WHERE day=?').get(day) || { tokens: 0, usd: 0 }
}
function apply(db, s, now, limits) {
  const latest = db.prepare('SELECT * FROM cursors WHERE source=?').get(s.source)
  if (JSON.stringify(latest) !== JSON.stringify(s.prev))
    throw Object.assign(Error('Cursor advanced'), { code: 'ADVANCED' })
  const get = db.prepare('SELECT * FROM usage WHERE day=? AND msg=?')
  const put = db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?)')
  const saveModel = db.prepare('INSERT OR REPLACE INTO usage_models VALUES(?,?,?)')
  const inc = db.prepare(
    'INSERT INTO volume VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens,usd=usd+excluded.usd',
  )
  for (const { date, id, values, model } of s.messages.values()) {
    const old = get.get(date, id)
    const nums = values.map((n, i) => Math.max(n, old?.['abcd'[i]] || 0))
    const usd = price(nums, limits.prices?.[model]) ?? old?.usd ?? 0
    const delta = nums.reduce((sum, v, i) => sum + v - (old?.['abcd'[i]] || 0), 0)
    put.run(date, id, ...nums, usd)
    if (typeof model === 'string' && model) saveModel.run(date, id, key(model))
    inc.run(date, delta, usd - (old?.usd || 0))
  }
  if (s.reset) db.prepare('DELETE FROM issues WHERE source=?').run(s.source)
  const log = db.prepare(
    'INSERT INTO issues VALUES(?,?,?,?,?) ON CONFLICT(source,day,kind) DO UPDATE SET n=n+excluded.n',
  )
  for (const { date, kind, position, n } of s.issues.values())
    log.run(s.source, date, kind, position, n)
  db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?,?)').run(
    s.source,
    s.offset,
    s.stamp,
    s.tail,
    now,
  )
  return volume(db, s.today)
}
function legacyBasis(limits) {
  return key(JSON.stringify([limits.timezone, limits.dailyReset, limits.projectIds, limits.prices]))
}
function basis(limits) {
  const ordered = (obj) =>
    Object.entries(obj || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return key(
    JSON.stringify([
      'v2',
      limits.timezone || 'UTC',
      limits.dailyReset || '00:00',
      ordered(limits.projectIds),
      limits.dailyEstimatedUSD ? ordered(limits.prices) : null,
    ]),
  )
}
function compatible(stored, limits) {
  return (
    stored === basis(limits) ||
    stored === legacyBasis(limits) ||
    (!limits.dailyEstimatedUSD && stored === legacyBasis({ ...limits, prices: undefined }))
  )
}
function ensureBasis(db, limits) {
  const expected = basis(limits)
  db.prepare("INSERT OR IGNORE INTO meta VALUES('basis',?)").run(expected)
  const stored = db.prepare("SELECT v FROM meta WHERE k='basis'").get().v
  if (stored !== expected && compatible(stored, limits))
    db.prepare("UPDATE meta SET v=? WHERE k='basis'").run(expected)
  else if (stored !== expected)
    throw Object.assign(Error('policy changed: run doctor --repair'), { code: 'BASIS' })
}
function sync(db, file, limits, now, { reset = false, full = false, admission = false } = {}) {
  const { transaction } = require('./db.cjs')
  let conflicts = 0,
    batches = 0
  for (;;) {
    // The client can dispatch the first hook before creating the transcript.
    let s
    for (let attempt = 0; ; attempt++) {
      try {
        s = observe(db, file, now, limits, reset, admission)
        break
      } catch (e) {
        if (e.code !== 'ENOENT' || full || attempt === 4) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt)
      }
    }
    const remainingBytes = Math.max(0, fs.statSync(file).size - s.offset)
    if (remainingBytes && !s.partial && !s.stamp.startsWith('discard:')) s.more = true
    try {
      transaction(db, () => {
        ensureBasis(db, limits)
        if (s.more)
          db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(
            'backlog:' + s.source,
            String(remainingBytes),
          )
        else db.prepare('DELETE FROM meta WHERE k=?').run('backlog:' + s.source)
        if (
          !s.deferred &&
          (reset || !s.prev || s.bytes || s.prev.offset !== s.offset || s.prev.stamp !== s.stamp)
        )
          apply(db, s, now, limits)
        else if (
          JSON.stringify(db.prepare('SELECT * FROM cursors WHERE source=?').get(s.source)) !==
          JSON.stringify(s.prev)
        )
          throw Object.assign(Error('Cursor advanced'), { code: 'ADVANCED' })
      })
    } catch (e) {
      if (e.code === 'ADVANCED' && ++conflicts < 8) continue
      throw e
    }
    reset = false
    batches++
    if (
      [...s.issues.values()].some(
        (r) => r.kind !== 'model missing price' || limits.dailyEstimatedUSD,
      )
    )
      console.error('Metering gaps detected. Run doctor --metering.')
    if (!s.more || (!full && batches >= (admission ? 1 : 2)))
      return {
        source: s.source,
        offset: s.offset,
        partial: s.partial,
        more: s.more,
        batches,
        remainingBytes,
      }
  }
}
module.exports = {
  sourceKey,
  load,
  readOnly,
  validate,
  clock,
  price,
  file,
  observe,
  apply,
  fields,
  sync,
  volume,
  basis,
  compatible,
  ensureBasis,
}
