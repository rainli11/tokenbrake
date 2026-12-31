const fs = require('node:fs'),
  path = require('node:path')
const { sessionKey: key } = require('./policy.cjs')
const store = require('./db.cjs'),
  budget = require('./budget.cjs')
function projectKey(cwd, ids = {}) {
  let dir = path.resolve(cwd || '.')
  const norm = (p) =>
    process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)
  // macOS commonly exposes the same project under /var and /private/var.
  const physical = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p))
  const roots = new Map(Object.entries(ids).map(([p, id]) => [norm(p), id]))
  if (roots.has(norm(dir))) return key('project:' + roots.get(norm(dir)))
  for (const [p, id] of Object.entries(ids)) roots.set(norm(physical(p)), id)
  dir = physical(dir)
  const start = dir
  let git, settings
  for (;;) {
    if (roots.has(norm(dir))) return key('project:' + roots.get(norm(dir)))
    if (!git && fs.existsSync(path.join(dir, '.git'))) git = dir
    if (!settings && fs.existsSync(path.join(dir, '.claude', 'settings.local.json'))) settings = dir
    if (dir === path.dirname(dir)) break
    dir = path.dirname(dir)
  }
  return key(git || settings || start)
}
function record(event, limit, t) {
  const started = performance.now()
  const limits = budget.load(),
    clock = budget.clock(limits)
  const session = key(event.session_id),
    request = key(event.tool_use_id)
  const project = projectKey(event.cwd, limits.projectIds)
  return store.open((db) => {
    const identity = () => {
      db.exec("INSERT OR IGNORE INTO meta VALUES('identityKey',hex(randomblob(32)))")
      const secret = db.prepare("SELECT v FROM meta WHERE k='identityKey'").get().v
      return require('node:crypto')
        .createHmac('sha256', secret)
        .update(require('./records.cjs').canonical([event.tool_name, event.tool_input ?? null]))
        .digest('hex')
    }
    const lookup = db.prepare(
      'SELECT digest FROM slots LEFT JOIN identities USING(session,request) WHERE session=? AND request=?',
    )
    const metered = limits.dailyObservedTokens || limits.dailyEstimatedUSD
    let problem
    if (metered && !lookup.get(session, request)) {
      try {
        const result = budget.sync(db, event.transcript_path, limits, t ?? Date.now(), {
          admission: true,
        })
        if (result.more && limits.meteringErrorPolicy !== 'warn')
          problem = 'metering backlog: ' + result.remainingBytes + ' bytes remaining'
      } catch (e) {
        if (e.errcode || e.code === 'BUSY' || ['EACCES', 'EPERM', 'ENOSPC'].includes(e.code))
          throw e
        problem =
          e.code === 'BASIS'
            ? e.message
            : e.code === 'ADVANCED'
              ? 'metering busy: retry'
              : 'transcript unavailable'
      }
    }
    return store.transaction(db, () => {
      require('./limits-journal.cjs').recover(db)
      if (JSON.stringify(budget.load(false)) !== JSON.stringify(limits))
        throw Object.assign(Error('Limits changed during admission. Retry.'), { code: 'BUSY' })
      require('./limits-journal.cjs').registerLimits()
      const now = t ?? Date.now(),
        day = clock(now)
      const policy = key(JSON.stringify(limits))
      const previous = lookup.get(session, request)
      const row = {
        time: now,
        session,
        request,
        project,
        tool: event.tool_name,
        cap: limit,
        policy,
        live:
          event.hook_event_name === 'PreToolUse' &&
          typeof event.permission_mode === 'string' &&
          typeof event.transcript_path === 'string',
      }
      const digest = identity()
      let reason, volume
      if (previous) {
        if (previous.digest && previous.digest !== digest)
          reason = 'request ID reused with different input'
      } else {
        reason = problem
        try {
          budget.ensureBasis(db, limits)
        } catch (e) {
          if (e.code !== 'BASIS') throw e
          reason = e.message
        }
        if (metered && !reason) {
          volume = budget.volume(db, day)
          const issue = db
            .prepare(
              "SELECT kind FROM issues WHERE source=? AND day=? AND (kind!='model missing price' OR ?=1) LIMIT 1",
            )
            .get(budget.sourceKey(event.transcript_path), day, limits.dailyEstimatedUSD ? 1 : 0)
          if (issue && limits.meteringErrorPolicy !== 'warn')
            reason = issue.kind + '; run doctor --metering and bootstrap <file> --rescan'
        }
      }
      if (!previous && !reason) {
        const current = db.prepare('SELECT used,extra FROM sessions WHERE id=?').get(session)
        if (current && current.used >= limit + current.extra) reason = 'session'
        else if (limits.globalDailyCalls && store.counter(db, day, '*') >= limits.globalDailyCalls)
          reason = 'globalDailyCalls'
        else if (
          limits.projectDailyCalls &&
          store.counter(db, day, project) >= limits.projectDailyCalls
        )
          reason = 'projectDailyCalls'
        else if (
          limits.burst &&
          db
            .prepare(
              "SELECT 1 FROM events WHERE decision='ALLOW' AND time>? ORDER BY time DESC LIMIT 1 OFFSET ?",
            )
            .get(now - 1000 * limits.burst.seconds, limits.burst.calls - 1)
        )
          reason = 'burst'
        else if (limits.dailyObservedTokens && volume.tokens >= limits.dailyObservedTokens)
          reason = 'dailyObservedTokens'
        else if (limits.dailyEstimatedUSD && volume.usd >= limits.dailyEstimatedUSD)
          reason = 'dailyEstimatedUSD'
        if (!reason) {
          db.prepare('INSERT INTO identities VALUES(?,?,?)').run(session, request, digest)
          db.prepare('INSERT INTO slots VALUES(?,?)').run(session, request)
          db.prepare(
            'INSERT INTO sessions(id,used,updated) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET used=used+1,updated=excluded.updated',
          ).run(session, now)
        }
      }
      if (previous || reason)
        db.prepare('UPDATE sessions SET updated=? WHERE id=?').run(now, session)
      row.reason = reason
      row.decision = reason ? 'DENY' : previous ? 'RETRY' : 'ALLOW'
      store.add(db, row, day)
      const timing = {
        time: now,
        decision: row.decision,
        code: require('./decisions.cjs').classify(reason).code,
        ms: Math.ceil(performance.now() - started),
      }
      db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(
        'lastHook:' + project,
        JSON.stringify(timing),
      )
      return reason
    })
  })
}
function read(days = 30, now = Date.now()) {
  if (!store.supported()) return []
  store.assertLedgerPresent()
  if (!fs.existsSync(store.file)) return []
  return store.open(
    (db) =>
      db
        .prepare('SELECT * FROM events WHERE time BETWEEN ? AND ? ORDER BY time,rowid')
        .all(now - days * store.DAY, now),
    { readOnly: true },
  )
}
function coverage(days) {
  const map = new Map()
  for (const r of read(days)) map.set(r.session + r.request, r.decision)
  return map
}
function status() {
  return store.open(
    (db) =>
      db
        .prepare('SELECT id AS session,used,extra,updated FROM sessions ORDER BY updated DESC')
        .all(),
    { readOnly: true },
  )
}
async function grant(id, value, input = process.stdin, output = process.stdout) {
  const n = require('./policy.cjs').cap(value)
  if (!value || !/^[0-9a-f]{16}$/.test(id) || !input.isTTY || !output.isTTY)
    throw Error('Grant requires a valid session, increment and interactive terminal')
  const rl = require('node:readline/promises').createInterface({ input, output })
  try {
    if ((await rl.question('Add ' + n + ' slots to ' + id + '? Type GRANT: ')) !== 'GRANT')
      throw Error('Cancelled')
    return store.write((db) => {
      if (
        !db
          .prepare('UPDATE sessions SET extra=extra+?,updated=? WHERE id=? AND extra+?<=99')
          .run(n, Date.now(), id, n).changes
      )
        throw Error('Unknown session or cumulative grant exceeds 99')
      return { id, added: n }
    })
  } finally {
    rl.close()
  }
}
module.exports = { record, read, coverage, projectKey, status, grant }
