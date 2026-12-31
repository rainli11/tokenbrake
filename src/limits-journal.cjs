const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { home } = require('./state.cjs')
const store = require('./db.cjs')
const file = path.join(home, 'limits.json')
const journal = path.join(home, 'limits.pending.json')
const marker = path.join(home, 'limits.saved')
function raw(target) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile()) throw Error('Refusing non-regular limits file')
  return fs.readFileSync(target, 'utf8')
}
function replace(target, content) {
  const temp = target + '.' + randomUUID()
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(temp, target)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}
function restore(target, content) {
  if (raw(target) === content) return
  if (content === null) fs.rmSync(target, { force: true })
  else replace(target, content)
}
// A committed row is authoritative. Keep the filesystem journal only for recovery
// of previous releases or when the process exits before SQLite commits.
function ensureTable(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS policy_commit(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision TEXT NOT NULL, previous TEXT, current TEXT NOT NULL)',
  )
}
function recover(db) {
  const pending = raw(journal)
  if (pending === null) return
  const { id, before, after } = JSON.parse(pending)
  if (
    typeof id !== 'string' ||
    (before !== null && typeof before !== 'string') ||
    typeof after !== 'string'
  )
    throw Error('Invalid limits recovery journal')
  if (!id || !after.trim()) throw Error('Empty limits transaction')
  for (const config of [before, after]) {
    if (config !== null) JSON.parse(config.replace(/^\uFEFF/, ''))
  }
  ensureTable(db)
  const saved = db
    .prepare('SELECT revision,previous,current FROM policy_commit WHERE singleton=1')
    .get()
  const commit = saved?.revision ?? db.prepare("SELECT v FROM meta WHERE k='limitsCommit'").get()?.v
  if (saved && commit === id && (saved.previous !== before || saved.current !== after))
    throw Error('Inconsistent limits recovery journal. Review the saved rules.')
  const current = raw(file)
  if (current !== null && current !== before && current !== after)
    throw Error('Limits changed outside TokenBrake during recovery. Review limits.pending.json.')
  const committed = commit === id
  restore(file, committed ? after : before)
  if (committed) {
    restore(path.join(home, 'limits.previous.json'), before ?? '{}\n')
    if (!fs.existsSync(marker)) replace(marker, '1\n')
  }
  fs.unlinkSync(journal)
}
function settle() {
  if (fs.lstatSync(home, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error('Refusing linked state directory')
  if (fs.lstatSync(journal, { throwIfNoEntry: false })) store.write(recover)
}
function readLimits(resolvePending = true) {
  if (resolvePending) settle()
  const result = raw(file)
  if (result === null && fs.lstatSync(marker, { throwIfNoEntry: false }))
    throw Object.assign(
      Error('Previously saved limits.json is missing. Restore the saved configuration.'),
      { code: 'LIMITS_MISSING' },
    )
  return result
}
function registerLimits() {
  if (!fs.existsSync(marker) && raw(file) !== null) replace(marker, '1\n')
}
function stage(db, id, before, after) {
  if (raw(file) !== before) throw Error('Configuration changed before saving. Preview again.')
  replace(journal, JSON.stringify({ id, before, after }))
  replace(file, after)
  ensureTable(db)
  db.prepare('INSERT OR REPLACE INTO policy_commit VALUES(1,?,?,?)').run(id, before, after)
}
module.exports = { registerLimits, readLimits, replace, recover, settle, stage }
