const fs = require('node:fs'),
  path = require('node:path')
const store = require('./db.cjs'),
  state = require('./state.cjs'),
  budget = require('./budget.cjs')
const { home, root } = state
const journal = path.join(home, 'history')
const names = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
function migrate(apply) {
  for (const dir of [root, journal]) {
    if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory())
      throw Error('Expected a local state directory')
  }
  const sessions = names(root).filter((n) => /^[a-f0-9]{16}$/.test(n))
  const files = names(journal)
    .filter((n) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n))
    .sort()
  const info = {
    sessions: sessions.length,
    files: files.length,
    slots: 0,
    grants: 0,
    events: 0,
    apply,
  }
  if (fs.existsSync(path.join(journal, 'incomplete')))
    throw Error('Incomplete legacy ledger. Reconcile missing decisions before migration.')
  const clock = budget.clock(budget.load())
  function importAll(db) {
    if (db && !db.prepare("SELECT 1 FROM meta WHERE k='migration' AND v='pending'").get())
      throw Error('Existing ledger: migration refused')
    for (const session of sessions) {
      const row = state.inspect(session),
        dir = path.join(root, session)
      const slots = names(dir).filter((n) => /^slot-[1-9]\d*$/.test(n))
      info.grants += row.extra
      info.slots += slots.length
      const unique = new Set()
      for (const n of slots) {
        const f = path.join(dir, n)
        if (!fs.lstatSync(f).isFile()) throw Error('Invalid legacy slot')
        const token = fs.readFileSync(f, 'utf8')
        if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid slot value')
        if (unique.has(token.slice(0, 16))) throw Error('Duplicate slot ID in ' + session)
        unique.add(token.slice(0, 16))
        if (db) db.prepare('INSERT INTO slots(session,request) VALUES(?,?)').run(session, token.slice(0, 16))
      }
      if (db)
        db.prepare('INSERT INTO sessions(id,used,extra,updated) VALUES(?,?,?,?)').run(
          session,
          slots.length,
          row.extra,
          Date.parse(row.updated),
        )
    }
    const observed = new Map()
    for (const name of files) {
      const file = path.join(journal, name)
      if (!fs.lstatSync(file).isFile()) throw Error('Invalid legacy history file')
      let number = 0
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        number++
        if (!line.trim()) continue
        let r
        try {
          r = JSON.parse(line)
        } catch {
          throw Error('Invalid legacy JSON at ' + name + ':' + number)
        }
        info.events++
        if (
          !r ||
          !require('./policy.cjs').isDelegationTool(r.tool) ||
          !['ALLOW', 'RETRY', 'DENY'].includes(r.decision) ||
          !Number.isSafeInteger(r.time) ||
          ![r.session, r.request, r.project].every((k) => /^[a-f0-9]{16}$/.test(k))
        )
          throw Error('Invalid legacy record at ' + name + ':' + number)
        const d = clock(r.time)
        if (!db) continue
        store.add(db, { ...r, live: false }, d)
        if (r.source && r.observed) {
          const k = d + ':' + r.source,
            prev = observed.get(k) || 0
          if (r.observed > prev) {
            db.prepare(
              'INSERT INTO volume(day,tokens,usd) VALUES(?,?,0) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens',
            ).run(d, r.observed - prev)
            observed.set(k, r.observed)
          }
        }
      }
    }
    if (db) db.exec("UPDATE meta SET v='done' WHERE k='migration'")
    return info
  }
  if (!apply) return importAll(null)
  return store.open((db) => store.transaction(db, () => importAll(db)), { migration: true })
}
function gc(days, apply, sessionsOnly = false, opt = {}) {
  const now = Date.now(),
    cut = now - Math.max(days, 2) * store.DAY
  const result = store.open((db) => {
    const summary = { apply, files: 0 }
    const cleanup = (table, filter, value) => {
      const rows = db
        .prepare('SELECT count(*) AS n FROM ' + table + ' WHERE ' + filter)
        .get(value).n
      summary[table] = rows
      if (!apply || !rows) return
      if (['sessions', 'slots', 'identities'].includes(table)) {
        db.prepare('DELETE FROM ' + table + ' WHERE ' + filter).run(value)
        return
      }
      const statement = db.prepare(
        'DELETE FROM ' +
          table +
          ' WHERE rowid IN (SELECT rowid FROM ' +
          table +
          ' WHERE ' +
          filter +
          ' LIMIT 500)',
      )
      let deleted = 0
      while (deleted < rows) {
        const n = statement.run(value).changes
        if (!n) break
        deleted += n
      }
      summary[table] = deleted
    }
    store.transaction(db, () => {
      cleanup('identities', 'session IN (SELECT id FROM sessions WHERE updated<?)', cut)
      cleanup('slots', 'session IN (SELECT id FROM sessions WHERE updated<?)', cut)
      cleanup('sessions', 'updated<?', cut)
    })
    if (!sessionsOnly) {
      cleanup('events', 'time<?', cut)
      if (apply)
        db.prepare(
          "DELETE FROM meta WHERE k IN (SELECT 'backlog:'||source FROM cursors WHERE updated<?)",
        ).run(cut)
      cleanup('cursors', 'updated<?', cut)
      for (const table of ['totals', 'volume', 'usage', 'usage_models', 'observation_time', 'issues'])
        cleanup(table, 'day<?', Math.floor(cut / store.DAY) - 1)
    }
    return summary
  })
  if (sessionsOnly) return result
  function remove(dir, n, age) {
    const file = path.join(dir, n),
      st = fs.lstatSync(file)
    if (!st.isFile() || now - st.mtimeMs < age * store.DAY) return
    result.files++
    if (apply) fs.unlinkSync(file)
  }
  for (const name of ['cache-v1', 'cache-v2', 'cache-v3', 'backups']) {
    const dir = path.join(home, name)
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) continue
    for (const n of names(dir)) {
      if (name === 'backups') {
        const folder = path.join(dir, n)
        if (!/^[a-f0-9]{16}$/.test(n) || !fs.lstatSync(folder).isDirectory()) continue
        const ids = names(folder)
          .filter((f) => /^\d+-[a-f0-9-]+\.bak$/.test(f))
          .sort()
        for (const id of ids.slice(1, -10)) remove(folder, id, 1)
        // Explicit cleanup includes even the first rollback point.

        if (opt['--backups']) {
          for (const id of new Set([...ids.slice(0, 1), ...ids.slice(-10)]))
            remove(folder, id, Math.max(days, 2))
        }
      } else if (/^[a-f0-9]{16}\.cache(?:\.[a-f0-9-]{36})?$/.test(n)) remove(dir, n, 14)
    }
  }
  if (opt['--reports']) {
    const dir = path.join(home, 'reports')
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
      for (const n of names(dir))
        if (/^tokenbrake-\d+(-[a-f0-9-]{36})?\.html$/.test(n)) remove(dir, n, Math.max(days, 2))
  }
  if (opt['--snapshots']) {
    const snapshots = names(home)
      .filter((n) => /^repair-\d+\.sqlite$/.test(n) && fs.lstatSync(path.join(home, n)).isFile())
      .sort()
    for (const n of snapshots.slice(0, -1)) remove(home, n, Math.max(days, 2))
  }
  return result
}
module.exports = { gc, migrate, journal }
