const fs = require('node:fs'),
  path = require('node:path')
const { home, mkdir } = require('./state.cjs')
const file = path.join(home, 'ledger.sqlite')
const initialized = path.join(home, 'ledger.initialized')
const DAY = 86400000
const schema = `
CREATE TABLE sessions(id TEXT PRIMARY KEY, used INTEGER DEFAULT 0, extra INTEGER DEFAULT 0, updated INTEGER);
CREATE TABLE slots(session TEXT,request TEXT,PRIMARY KEY(session,request));
CREATE TABLE events(time INTEGER,session TEXT,request TEXT,project TEXT,tool TEXT,decision TEXT,reason TEXT,cap INTEGER,policy TEXT,live INTEGER);
CREATE INDEX timeline ON events(time);
CREATE INDEX byProject ON events(project,time);
CREATE INDEX burst ON events(time) WHERE decision='ALLOW';
CREATE TABLE totals(day INTEGER,project TEXT,n INTEGER,PRIMARY KEY(day,project));
CREATE TABLE cursors(source TEXT PRIMARY KEY,offset INTEGER,stamp TEXT,tail TEXT,updated INTEGER);
CREATE TABLE usage(day INTEGER,msg TEXT,a INTEGER,b INTEGER,c INTEGER,d INTEGER,usd REAL,PRIMARY KEY(day,msg));
CREATE TABLE volume(day INTEGER PRIMARY KEY,tokens INTEGER,usd REAL);
CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT);
PRAGMA user_version=1;`
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn(db)
    db.exec('COMMIT')
    return result
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {}
    throw e
  }
}
function legacy() {
  return ['sessions', 'history'].some((name) => {
    const dir = path.join(home, name)
    return (
      fs.existsSync(dir) &&
      fs.readdirSync(dir).some((n) => /^[a-f0-9]{16}$|\.jsonl$|^incomplete$|^active.lock$/.test(n))
    )
  })
}
const SQLITE_BUSY = 5,
  SQLITE_LOCKED = 6
const wait = Number(process.env.BRAKE_BUSY_MS ?? 1500)
const BUSY_TIMEOUT_MS = Number.isInteger(wait) && wait >= 100 && wait <= 5000 ? wait : 1500
function ledgerError(error) {
  const primary = error.errcode & 255
  if (primary !== SQLITE_BUSY && primary !== SQLITE_LOCKED) return error
  return Object.assign(Error('Ledger busy. Retry after maintenance finishes.', { cause: error }), {
    code: 'BUSY',
  })
}
function supported(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number)
  return (
    (major > 22 || (major === 22 && minor >= 13)) && typeof process.getBuiltinModule === 'function'
  )
}
function sqlite() {
  if (!supported()) return
  return process.getBuiltinModule('node:sqlite')
}
function assertLedgerPresent() {
  if (!fs.existsSync(file) && fs.lstatSync(initialized, { throwIfNoEntry: false }))
    throw Object.assign(
      Error(
        'Initialized ledger is missing. Restore ledger.sqlite from a trusted backup before resuming.',
      ),
      {
        code: 'LEDGER_MISSING',
      },
    )
}
function open(fn, { migration = false, readOnly = false } = {}) {
  const driver = sqlite()
  if (!driver)
    throw Object.assign(
      Error('Live features need Node 22.13+ with node:sqlite. Use Node 24 LTS.'),
      { code: 'RUNTIME' },
    )
  for (const p of [home, file]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Refusing linked ledger or state directory')
  }
  assertLedgerPresent()
  if (readOnly) {
    if (!fs.existsSync(file)) return []
    const reader = new driver.DatabaseSync(file, { readOnly: true })
    try {
      reader.exec('PRAGMA busy_timeout=' + BUSY_TIMEOUT_MS + ';PRAGMA query_only=ON')
      return fn(reader)
    } catch (error) {
      throw ledgerError(error)
    } finally {
      reader.close()
    }
  }
  mkdir(home)
  if (!fs.existsSync(file)) {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600))
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  const db = new driver.DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=' + BUSY_TIMEOUT_MS + ';PRAGMA synchronous=FULL')
    const mode = process.env.BRAKE_JOURNAL
    if (mode && !['WAL', 'DELETE'].includes(mode)) throw Error('Use BRAKE_JOURNAL=WAL or DELETE')
    if (mode && db.prepare('PRAGMA journal_mode').get().journal_mode.toUpperCase() !== mode) {
      const actual = db.prepare('PRAGMA journal_mode=' + mode).get().journal_mode
      if (actual.toUpperCase() !== mode) throw Error('Requested journal mode unavailable')
    }
    const version = () => db.prepare('PRAGMA user_version').get().user_version
    const upgrading = version() > 0 && version() < 3
    if (!version() && fs.existsSync(initialized))
      throw Error('Initialized ledger has no schema. Restore it from backup.')
    if (!version())
      transaction(db, () => {
        if (version()) return
        if (!migration && legacy())
          throw Error('Legacy state found. Stop older hooks and run migrate --apply.')
        db.exec(schema)
        if (migration) db.exec("INSERT INTO meta(k,v) VALUES ('migration','pending')")
      })
    if (version() === 1)
      transaction(db, () => {
        if (version() !== 1) return
        db.exec(`
        DROP INDEX IF EXISTS retry;
        CREATE TABLE identities(session TEXT,request TEXT,digest TEXT,PRIMARY KEY(session,request));
        CREATE TABLE issues(source TEXT,day INTEGER,kind TEXT,position INTEGER,n INTEGER,PRIMARY KEY(source,day,kind));
        CREATE INDEX issueDay ON issues(day);
        PRAGMA user_version=2;`)
      })
    if (version() === 2)
      transaction(db, () => {
        if (version() !== 2) return
        db.exec(`
          CREATE TABLE IF NOT EXISTS usage_models(day INTEGER,msg TEXT,model TEXT,PRIMARY KEY(day,msg));
          CREATE TABLE IF NOT EXISTS policy_commit(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision TEXT NOT NULL, previous TEXT, current TEXT NOT NULL);
          CREATE TABLE observation_time(day INTEGER,msg TEXT,time INTEGER,PRIMARY KEY(day,msg));
          CREATE INDEX observation_clock ON observation_time(time);
          PRAGMA user_version=3;`)
        if (upgrading) db.exec("INSERT OR IGNORE INTO meta(k,v) VALUES('legacyPricing','strict')")
      })
    if (version() !== 3) throw Object.assign(Error('Unsupported ledger schema'), { code: 'SCHEMA' })
    if (!migration && db.prepare("SELECT 1 FROM meta WHERE k='migration' AND v='pending'").get())
      throw Error('Migration incomplete. Run migrate --apply.')
    try {
      fs.closeSync(fs.openSync(initialized, 'wx', 0o600))
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    return fn(db)
  } catch (e) {
    throw ledgerError(e)
  } finally {
    db.close()
  }
}
const write = (fn) => open((db) => transaction(db, fn))
const statements = new WeakMap()
function statement(db, sql) {
  let cache = statements.get(db)
  if (!cache) {
    cache = new Map()
    statements.set(db, cache)
  }
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql))
  return cache.get(sql)
}
function counter(db, day, project) {
  return statement(db, 'SELECT n FROM totals WHERE day=? AND project=?').get(day, project)?.n || 0
}
function add(db, row, day) {
  db.prepare(
    'INSERT INTO events(time,session,request,project,tool,decision,reason,cap,policy,live) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.time,
    row.session,
    row.request,
    row.project,
    row.tool,
    row.decision,
    row.reason || 'ok',
    row.cap ?? null,
    row.policy ?? null,
    row.live ? 1 : 0,
  )
  if (row.decision === 'ALLOW') {
    const inc = db.prepare(
      'INSERT INTO totals(day,project,n) VALUES(?,?,1) ON CONFLICT(day,project) DO UPDATE SET n=n+1',
    )
    for (const project of ['*', row.project]) inc.run(day, project)
  }
}
function preflight() {
  assertLedgerPresent()
  if (!sqlite()) throw Error('Hook installation needs node:sqlite. Use Node 24 LTS.')
  if (fs.lstatSync(home, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error('Refusing linked state directory')
  if (!fs.existsSync(file)) {
    if (legacy()) throw Error('Legacy state found. Stop older hooks and run migrate --apply.')
    return
  }
  open(
    (db) => {
      const version = db.prepare('PRAGMA user_version').get().user_version
      if (![1, 2, 3].includes(version))
        throw Error('Unsupported or uninitialized ledger. Run doctor.')
      if (db.prepare("SELECT 1 FROM meta WHERE k='migration' AND v='pending'").get())
        throw Error('Migration incomplete. Run migrate --apply.')
    },
    { readOnly: true },
  )
}
module.exports = {
  assertLedgerPresent,
  supported,
  preflight,
  open,
  write,
  transaction,
  legacy,
  file,
  DAY,
  counter,
  statement,
  add,
}
