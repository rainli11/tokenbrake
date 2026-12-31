const fs = require('node:fs'),
  path = require('node:path')
const settings = require('./settings.cjs'),
  store = require('./db.cjs')
const { home } = require('./state.cjs')
const { projectKey } = require('./history.cjs')
const { sessionKey: key } = require('./policy.cjs')
const budget = require('./budget.cjs')
const { desktop, projects } = require('./discovery.cjs')
const { journal } = require('./maintenance.cjs')
function doctor(project, repair = false, live = false, metering = false) {
  const checks = []
  const check = (name, status, detail) => checks.push({ name, status, detail })
  function attempt(name, fn) {
    try {
      return fn()
    } catch (e) {
      check(
        name,
        'error',
        e.code === 'ENOENT' ? 'Path missing. Specify --project and run install.' : e.message,
      )
    }
  }
  const limits = attempt('limits', () => {
    const opts = budget.load()
    check('limits', 'ok', Object.keys(opts))
    return opts
  })
  const installed = attempt('handler', () => {
    const file = settings.locate(project)
    if (!fs.existsSync(file)) throw Error('Not installed. Run install --project DIR.')
    const obj = settings.parse(fs.readFileSync(file, 'utf8'), file)
    const entries = (obj.hooks?.PreToolUse || []).flatMap((e) =>
      (e.hooks || []).filter(settings.owned).map((h) => ({ e, h })),
    )
    if (
      (obj.hooks?.PreToolUse || []).some((group) =>
        group.hooks?.some(
          (h) => /cli\.cjs["']?\s+hook\b/.test(h.command || '') && !settings.owned(h),
        ),
      )
    )
      check(
        'legacyHook',
        'warning',
        'Unmarked CLI hook found. Remove the legacy entry and reinstall with the Agent/Task matcher.',
      )
    const { e, h } = entries[0] || {}
    const n = h?.command.match(/ hook (\d+) /)?.[1]
    const runtime = h?.command.match(/^"([^"]+)"/)?.[1]
    if (
      !runtime ||
      !path.isAbsolute(runtime) ||
      !fs.existsSync(runtime) ||
      !fs.statSync(runtime).isFile()
    )
      throw Error('Missing handler or Node executable. Reinstall and check /hooks.')
    fs.accessSync(runtime, fs.constants.X_OK)
    const current = process.execPath.replaceAll('\\', '/')
    const normalize = (cmd) => cmd.replace(/^"[^"]+"/, () => '"' + current + '"')
    check(
      'runtime',
      runtime === current ? 'ok' : 'warning',
      runtime === current
        ? 'Current Node runtime'
        : 'Installed Node differs. Verify its version or reinstall.',
    )
    if (
      obj.disableAllHooks ||
      entries.length !== 1 ||
      e.matcher !== settings.matcher ||
      !n ||
      normalize(h.command) !== settings.config(n).hooks[0].command ||
      h.async
    )
      throw Error('Missing, disabled, duplicate or stale handler. Reinstall and check /hooks.')
    const expected = settings.handlers(n)
    for (const name of settings.samples) {
      if (
        !obj.hooks[name]?.some(
          (e) =>
            e.matcher === expected[name][0].matcher &&
            e.hooks?.some(
              (h) =>
                h.type === 'command' &&
                typeof h.command === 'string' &&
                Boolean(h.async) === Boolean(expected[name][0].hooks[0].async) &&
                normalize(h.command) === expected[name][0].hooks[0].command &&
                fs.existsSync(h.command.match(/^"([^"]+)"/)?.[1] || ''),
            ),
        )
      )
        check(name, 'warning', 'Missing sampler. Reinstall to collect trailing usage.')
    }
    check('handler', 'ok', Number(n))
    return {
      cap: Number(n),
      since: settings.installedSince(file, fs.readFileSync(file, 'utf8')),
      dir: path.dirname(path.dirname(file)),
    }
  })
  attempt('logs', () =>
    check('logs', 'info', { cli: fs.existsSync(projects), desktop: desktop().length }),
  )
  if (!fs.existsSync(store.file) && store.legacy())
    check(
      'migration',
      'error',
      'Stop v0.4 hooks, then migrate --apply. Legacy locks do not control SQLite.',
    )
  for (const marker of ['active.lock', 'incomplete']) {
    if (fs.existsSync(path.join(journal, marker)))
      check(
        marker,
        'warning',
        'Legacy marker retained. Verify the old journal before migration. Do not delete evidence.',
      )
  }
  attempt('ledger', () =>
    store.open((db) => {
      const integrity = db.prepare('PRAGMA quick_check').get().quick_check
      if (integrity !== 'ok')
        throw Error('Integrity check failed. Preserve the database and restore a known good copy.')
      const now = Date.now()
      if (metering) {
        const backlogs = db
          .prepare(
            "SELECT substr(k,9) AS source,v AS bytesRemaining FROM meta WHERE k LIKE 'backlog:%' LIMIT 100",
          )
          .all()
        check('backlog', backlogs.length ? 'warning' : 'info', backlogs)
        const issues = db
          .prepare(
            'SELECT source,day,kind,position AS byteOffset,n FROM issues ORDER BY day DESC LIMIT 100',
          )
          .all()
        const cursors = db
          .prepare('SELECT source,offset,updated FROM cursors ORDER BY updated DESC LIMIT 100')
          .all()
        const samples = db
          .prepare("SELECT k AS event,v AS lastSeenMs FROM meta WHERE k LIKE 'sample:%'")
          .all()
        check('metering', issues.length ? 'warning' : 'info', {
          issues,
          cursors,
          samples,
          recovery:
            'Correct the source or prices, then bootstrap <file> --rescan. Use warn only if incomplete totals are acceptable.',
        })
      }
      const inconsistent = db
        .prepare(
          'SELECT count(*) AS n FROM sessions WHERE used<>(SELECT count(*) FROM slots WHERE session=sessions.id)',
        )
        .get().n
      const basis = limits && budget.basis(limits)
      const stored = db.prepare("SELECT v FROM meta WHERE k='basis'").get()?.v
      const changed = stored && basis && !budget.compatible(stored, limits)
      if (changed)
        check('migrationPreview', 'warning', {
          currentDay: budget.clock(limits)(now),
          action:
            'Rebuild current-day call counters. Existing project IDs cannot be remapped. Rescan affected transcripts for prices and time boundaries.',
          before: stored,
          after: basis,
        })
      if (repair) {
        const copy = path.join(home, 'repair-' + Date.now() + '.sqlite')
        db.prepare('VACUUM INTO ?').run(copy)
        store.transaction(db, () => {
          if (inconsistent)
            db.exec(
              'UPDATE sessions SET used=(SELECT count(*) FROM slots WHERE session=sessions.id)',
            )
          if (limits && JSON.stringify(budget.load(false)) !== JSON.stringify(limits))
            throw Error('Limits changed during repair. Preview again.')
          if (changed) {
            const day = budget.clock(limits),
              today = day(now)
            const rows = db
              .prepare("SELECT time,project FROM events WHERE decision='ALLOW' AND time>=?")
              .all(now - 2 * store.DAY)
            db.prepare('DELETE FROM totals WHERE day=?').run(today)
            const add = db.prepare(
              'INSERT INTO totals VALUES(?,?,1) ON CONFLICT(day,project) DO UPDATE SET n=n+1',
            )
            for (const row of rows)
              if (day(row.time) === today) {
                add.run(today, '*')
                add.run(today, row.project)
              }
            if (limits.dailyEstimatedUSD) require('./limits-editor.cjs').reprice(db, limits, today)
            db.prepare("UPDATE meta SET v=? WHERE k='basis'").run(basis)
            check(
              'metering',
              'warning',
              'Cursors retained. Run bootstrap <file> --rescan for affected sources.',
            )
            check(
              'history',
              'warning',
              'Counters rebuilt for current day. Historical project IDs and previous cost observations retain old attribution.',
            )
            check('basis', 'ok', today)
          }
        })
        check('repair', 'ok', path.basename(copy))
      } else if (inconsistent || changed)
        check(
          'repair',
          'error',
          'Review configuration and run doctor --repair while hooks are stopped.',
        )
      check('journal', 'info', db.prepare('PRAGMA journal_mode').get().journal_mode)
      check('ledger', 'ok', 'SQLite quick_check passed')
      const id = projectKey(installed?.dir || project, limits?.projectIds)
      const timing = db.prepare('SELECT v FROM meta WHERE k=?').get('lastHook:' + id)
      if (timing) {
        const sample = JSON.parse(timing.v)
        check('lastDecision', sample.ms >= 1000 ? 'warning' : 'info', sample)
      }
      const last = db
        .prepare('SELECT * FROM events WHERE project=? ORDER BY time DESC,rowid DESC LIMIT 1')
        .get(id)
      if (
        last &&
        installed &&
        limits &&
        (last.cap !== installed.cap || last.policy !== key(JSON.stringify(limits)))
      )
        check('policy', 'warning', 'Differs from last project decision')
      const seen =
        installed &&
        limits &&
        db
          .prepare(
            'SELECT time FROM events WHERE live=1 AND project=? AND cap=? AND policy=? AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT 1',
          )
          .get(
            id,
            installed.cap,
            key(JSON.stringify(limits)),
            Math.max(now - store.DAY, installed.since),
            now,
          )
      check(
        'client',
        seen ? 'observed' : live ? 'error' : 'warning',
        seen
          ? new Date(seen.time).toISOString()
          : 'UNVERIFIED. Run a real Agent request in the project and repeat doctor --live.',
      )
      if (limits) {
        const day = budget.clock(limits)(now)
        const usage = db.prepare('SELECT tokens,usd FROM volume WHERE day=?').get(day)
        if (usage) {
          check('volume', 'info', usage)
        }
      }
    }),
  )
  const clientObserved = checks.some((c) => c.name === 'client' && c.status === 'observed')
  const configurationOK = !checks.some((c) => c.name !== 'client' && c.status === 'error')
  check(
    'enforcement',
    'unverified',
    'Client exit, timeout and denial compliance require a controlled client test.',
  )
  return {
    ok: configurationOK && (!live || clientObserved),
    configurationOK,
    clientObserved,
    enforcement: 'unverified',
    checks,
  }
}
module.exports = { doctor }
