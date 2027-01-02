const issueStatus = require('./metering-issues.cjs')
const fs = require('node:fs'),
  path = require('node:path')
const { home } = require('./state.cjs')
const { sessionKey: key } = require('./policy.cjs')
const file = path.join(home, 'limits.json')
const DAY = 86400000
const { fields, normalizeMessage } = require('./transcript.cjs')
const { MAX_LINE } = require('./lines.cjs')
const positive = (v) => Number.isSafeInteger(v) && v > 0
function validate(obj) {
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw Error('Expected limits object')
  for (const [name, value] of Object.entries(obj)) {
    if (name === 'meteringErrorPolicy' || name === 'missingPricePolicy') {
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
      if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
        throw Error('Use HH:MM')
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
    let discard = !reset && prev?.stamp === 'discard:' + stamp
    if (
      reset ||
      (prev && ((prev.stamp !== stamp && !discard) || st.size < start || tail(start) !== prev.tail))
    ) {
      start = 0
      discard = false
      reset = true
    }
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
      const m = normalizeMessage(r)
      if (!m?.usage) return true
      const { id, ts, model, values } = m
      if (!id || !Number.isFinite(ts)) {
        issue('missing timestamp or message ID', pos)
        return true
      }
      const date = day(ts),
        k = date + ':' + id
      const acc = messages.get(k) || { date, id, ts, values: [0, 0, 0, 0], model }
      values.forEach((n, i) => {
        acc.values[i] = Math.max(acc.values[i], n)
      })
      if (limits.dailyEstimatedUSD && (typeof model !== 'string' || !model))
        issue('missing price model ID', pos, date)
      else if (limits.prices && !Array.isArray(limits.prices?.[model]))
        issue(issueStatus.missingPrice, pos, date)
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
        state: 'deferred',
        issues: new Map(),
        partial: false,
      }
    }
    while (!discard && start + buf.length < st.size && !buf.includes(10) && buf.length <= MAX_LINE)
      buf = read(start, Math.min(st.size - start, buf.length * 2, MAX_LINE + 1))
    let i = 0,
      partial = false
    if (discard && start) i = buf.indexOf(10) + 1
    if (
      !i &&
      (buf.length > MAX_LINE || (discard && start) || start + buf.length < st.size) &&
      !buf.includes(10)
    ) {
      issue('oversized line', start)
      const offset = start + buf.length
      return {
        source,
        prev,
        state: 'discarding',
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
      state: partial ? 'partial' : offset < st.size ? 'pending' : 'complete',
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
  const get = require('./db.cjs').statement(db, 'SELECT * FROM usage WHERE day=? AND msg=?')
  const put = db.prepare('INSERT OR REPLACE INTO usage(day,msg,a,b,c,d,usd) VALUES(?,?,?,?,?,?,?)')
  const saveModel = db.prepare('INSERT OR REPLACE INTO usage_models(day,msg,model) VALUES(?,?,?)')
  const inc = db.prepare(
    'INSERT INTO volume(day,tokens,usd) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens,usd=usd+excluded.usd',
  )
  const timestamp = db.prepare('INSERT OR IGNORE INTO observation_time(day,msg,time) VALUES(?,?,?)')
  for (const { date, id, ts, values, model } of s.messages.values()) {
    timestamp.run(date, id, ts)
    const old = get.get(date, id)
    const nums = values.map((n, i) => Math.max(n, old?.['abcd'[i]] || 0))
    const usd = price(nums, limits.prices?.[model]) ?? old?.usd ?? 0
    if (!Number.isFinite(usd)) throw Error('Invalid cost estimate')
    const delta = nums.reduce((sum, v, i) => sum + v - (old?.['abcd'[i]] || 0), 0)
    put.run(date, id, ...nums, usd)
    if (typeof model === 'string' && model) saveModel.run(date, id, key(model))
    inc.run(date, delta, usd - (old?.usd || 0))
  }
  if (s.reset) db.prepare('DELETE FROM issues WHERE source=?').run(s.source)
  const log = db.prepare(
    'INSERT INTO issues(source,day,kind,position,n) VALUES(?,?,?,?,?) ON CONFLICT(source,day,kind) DO UPDATE SET n=n+excluded.n',
  )
  for (const { date, kind, position, n } of s.issues.values())
    log.run(s.source, date, kind, position, n)
  db.prepare(
    'INSERT OR REPLACE INTO cursors(source,offset,stamp,tail,updated) VALUES(?,?,?,?,?)',
  ).run(s.source, s.offset, s.stamp, s.tail, now)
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
function reprice(db, limits, day, automatic = false) {
  const rates = new Map(Object.entries(limits.prices || {}).map(([model, v]) => [key(model), v]))
  const update = db.prepare('UPDATE usage SET usd=? WHERE day=? AND msg=?')
  let unknown = 0
  let total = 0,
    tokens = 0,
    missing = 0
  const records = db.prepare(
    'SELECT u.*,m.model FROM usage u LEFT JOIN usage_models m USING(day,msg) WHERE u.day=?',
  )
  for (const row of records.iterate(day)) {
    const values = [row.a, row.b, row.c, row.d]
    const cost = price(values, rates.get(row.model))
    if (!row.model) unknown++
    if (cost === null) missing++
    if (cost !== null && !Number.isFinite(cost)) throw Error('费用超出范围，请检查价格。')
    tokens += values.reduce((a, b) => a + b, 0)
    total += cost ?? 0
    if (row.usd !== cost) update.run(cost ?? 0, day, row.msg)
  }
  const complete = !missing && tokens === volume(db, day).tokens
  if (
    !complete &&
    limits.dailyEstimatedUSD &&
    (unknown || tokens !== volume(db, day).tokens || !automatic)
  )
    throw Error(
      '今天存在缺少模型或价格的用量。请补齐价格或用 bootstrap <日志> --rescan 补账，再开启美元限额。',
    )
  if (!complete && limits.dailyEstimatedUSD)
    db.prepare('INSERT OR REPLACE INTO issues(source,day,kind,position,n) VALUES(?,?,?,?,?)').run(
      'pricing',
      day,
      issueStatus.missingPrice,
      0,
      missing,
    )
  if (complete) db.prepare("DELETE FROM issues WHERE day=? AND kind='model missing price'").run(day)
  db.prepare('UPDATE volume SET usd=? WHERE day=?').run(total, day)
}
function basisDetails(limits) {
  return JSON.stringify({
    clock: [limits.timezone || 'UTC', limits.dailyReset || '00:00'],
    projects: key(JSON.stringify(Object.entries(limits.projectIds || {}).sort())),
    prices: basis({ dailyEstimatedUSD: limits.dailyEstimatedUSD, prices: limits.prices }),
  })
}
function saveBasis(db, limits) {
  const set = db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)')
  set.run('basis', basis(limits))
  set.run('basisDetails', basisDetails(limits))
}
function rebuildCalls(db, day, now, today, maintenance) {
  const rows = db
    .prepare("SELECT time,project FROM events WHERE decision='ALLOW' AND time>=? LIMIT ?")
    .all(now - 2 * DAY, maintenance ? -1 : 5001)
  if (!maintenance && rows.length > 5000) throw Error('Call rebuild requires maintenance')
  db.prepare('DELETE FROM totals WHERE day=?').run(today)
  const inc = db.prepare(
    'INSERT INTO totals(day,project,n) VALUES(?,?,1) ON CONFLICT(day,project) DO UPDATE SET n=n+1',
  )
  for (const row of rows)
    if (day(row.time) === today) {
      inc.run(today, '*')
      inc.run(today, row.project)
    }
}
function rebin(db, day, today, maintenance) {
  // A reset can shift usage across calendar dates. Only move fully timed observations.
  const from = today - 3,
    to = today + 3
  const rows = db
    .prepare(
      'SELECT u.*,t.time,m.model FROM usage u LEFT JOIN observation_time t USING(day,msg) LEFT JOIN usage_models m USING(day,msg) WHERE u.day BETWEEN ? AND ? LIMIT ?',
    )
    .all(from, to, maintenance ? -1 : 5001)
  const total =
    db.prepare('SELECT sum(tokens) n FROM volume WHERE day BETWEEN ? AND ?').get(from, to).n || 0
  if (
    (!maintenance && rows.length > 5000) ||
    rows.some((r) => r.time == null) ||
    rows.reduce((n, r) => n + r.a + r.b + r.c + r.d, 0) !== total
  )
    throw Error(
      'Clock change needs timestamps. Restore the previous clock, bootstrap affected logs with --rescan, then retry with doctor --repair.',
    )
  const moved = rows.filter((r) => day(r.time) !== r.day)
  if (!moved.length) return
  const tables = ['usage', 'usage_models', 'observation_time']
  const remove = tables.map((table) =>
    db.prepare('DELETE FROM ' + table + ' WHERE day=? AND msg=?'),
  )
  const adjust = db.prepare(
    'INSERT INTO volume(day,tokens,usd) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens,usd=usd+excluded.usd',
  )
  const put = db.prepare('INSERT INTO usage(day,msg,a,b,c,d,usd) VALUES(?,?,?,?,?,?,?)')
  const model = db.prepare('INSERT INTO usage_models(day,msg,model) VALUES(?,?,?)')
  const time = db.prepare('INSERT INTO observation_time(day,msg,time) VALUES(?,?,?)')
  for (const r of moved) {
    for (const stmt of remove) stmt.run(r.day, r.msg)
    adjust.run(r.day, -(r.a + r.b + r.c + r.d), -r.usd)
  }
  for (const r of moved) {
    const date = day(r.time)
    put.run(date, r.msg, r.a, r.b, r.c, r.d, r.usd)
    if (r.model) model.run(date, r.msg, r.model)
    time.run(date, r.msg, r.time)
    adjust.run(date, r.a + r.b + r.c + r.d, r.usd)
  }
}
function ensureBasis(db, limits, now = Date.now(), maintenance = false) {
  const get = require('./db.cjs').statement(db, 'SELECT v FROM meta WHERE k=?')
  const stored = get.get('basis')?.v
  const old = get.get('basisDetails')?.v
  const expected = basis(limits)
  if (stored === expected && old) return
  if (!stored || compatible(stored, limits)) return saveBasis(db, limits)
  const prev = old && JSON.parse(old),
    next = JSON.parse(basisDetails(limits))
  const day = clock(limits),
    today = day(now)
  db.exec('SAVEPOINT policy_change')
  try {
    if (JSON.stringify(prev?.clock) !== JSON.stringify(next.clock)) {
      rebuildCalls(db, day, now, today, maintenance)
      rebin(db, day, today, maintenance)

      // A malformed line has no reliable date. Keep unresolved recent gaps visible.
      db.prepare(
        "INSERT OR IGNORE INTO issues(source,day,kind,position,n) SELECT source,?,kind,position,n FROM issues WHERE day BETWEEN ? AND ? AND kind!='model missing price'",
      ).run(today, today - 2, today + 2)
    }
    if (prev?.projects !== next.projects) {
      db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('projectChange',?)").run(String(today))
    }
    if (
      limits.dailyEstimatedUSD &&
      (prev?.prices !== next.prices || JSON.stringify(prev?.clock) !== JSON.stringify(next.clock))
    ) {
      if (
        !maintenance &&
        db.prepare('SELECT 1 FROM usage WHERE day=? LIMIT 1 OFFSET 5000').get(today)
      )
        throw Error('Large repricing requires maintenance')
      reprice(db, limits, today, true)
    }
    saveBasis(db, limits)
    db.exec('RELEASE policy_change')
  } catch (cause) {
    db.exec('ROLLBACK TO policy_change; RELEASE policy_change')
    if (maintenance) throw cause
    if (cause.errcode && (cause.errcode & 255) !== 19) throw cause
    throw Object.assign(Error('policy changed: run doctor --repair', { cause }), { code: 'BASIS' })
  }
}
function sync(
  db,
  file,
  limits,
  now,
  { reset = false, full = false, admission = false, verifyPolicy = admission } = {},
) {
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
    if (remainingBytes && !s.partial && s.state !== 'discarding') s.more = true
    try {
      transaction(db, () => {
        if (verifyPolicy && JSON.stringify(load(false)) !== JSON.stringify(limits))
          throw Object.assign(Error('Limits changed while sampling. Retry.'), { code: 'BUSY' })
        ensureBasis(db, limits, now)
        if (s.more)
          db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run(
            'backlog:' + s.source,
            String(remainingBytes),
          )
        else db.prepare('DELETE FROM meta WHERE k=?').run('backlog:' + s.source)
        if (
          s.state !== 'deferred' &&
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
    if ([...s.issues.values()].some((r) => issueStatus.relevant(r, limits)))
      console.error('Metering gaps detected. Run doctor --metering.')
    if (!s.more || (!full && batches >= (admission ? 1 : 2)))
      return {
        state: s.more && s.state === 'complete' ? 'pending' : s.state,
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
  saveBasis,
  reprice,
}
