const issueStatus = require('./metering-issues.cjs')
const fs = require('node:fs'),
  path = require('node:path')
const { cap } = require('./policy.cjs')
const settings = require('./settings.cjs')
const { doctor } = require('./doctor.cjs')
const history = require('./history.cjs')
const maintenance = require('./maintenance.cjs')
const help = `TokenBrake • Local audit and Agent/Task reminders. Shell access can bypass hooks.
  ui (--overview | --demo | --project DIR [--logs PATH | --desktop])
  scan [path | --desktop | --demo] [days] [--all] [--cap N] [--names] [--cache] [--follow-symlinks]
  replay <path> [cap] [--days N | --all]
  install [cap] | uninstall | restore (--original | --id FILE) | backups [--project DIR] [--dry-run]
  limits --from candidate.json [--apply] | fingerprint --rotate
  bootstrap <file.jsonl> [--rescan] | doctor [--probe] [--transcript FILE] [--metering] [--project DIR] [--live] [--repair] | config [cap] | status | grant <session> <1-99>
  migrate [--apply] | gc [days] [--dry-run | --apply] [--reports] [--snapshots] [--backups] | limits | history [days] | clean [days] [--apply] | demo | version | help
Add --json for machine output or scan --share-safe for redacted reports.\nDefault cap 2 (1–99), window 30 days. Use --all for undated logs.`
function positive(v) {
  if (!/^[1-9]\d{0,3}$/.test(String(v))) throw Error('Days must be 1–9999')
  return Number(v)
}
module.exports = async function main(cmd, args) {
  if (!cmd || ['help', '--help', '-h'].includes(cmd)) return console.log(help)
  const json = args.includes('--json')
  const emit = (data) =>
    json
      ? console.log(JSON.stringify(data))
      : Array.isArray(data)
        ? console.table(data)
        : console.log(data)
  args = args.filter((a) => a !== '--json')
  const opt = {},
    pos = []
  const allowed = {
    ui: ['--overview', '--project', '--logs'],
    meter: ['--tokenbrake-v2'],
    scan: ['--share-safe', '--names', '--all', '--cache', '--follow-symlinks', '--days', '--cap'],
    replay: ['--days', '--all', '--cap', '--cache', '--follow-symlinks'],
    install: ['--project', '--dry-run'],
    uninstall: ['--project', '--dry-run'],
    restore: ['--project', '--dry-run', '--id', '--original'],
    backups: ['--project'],
    bootstrap: ['--rescan'],
    limits: ['--from', '--apply'],
    fingerprint: ['--rotate'],
    doctor: ['--probe', '--transcript', '--metering', '--project', '--repair', '--live'],
    clean: ['--apply'],
    gc: ['--apply', '--dry-run', '--reports', '--snapshots', '--backups'],
    migrate: ['--apply', '--dry-run'],
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('--') || ['--demo', '--desktop'].includes(a)) {
      pos.push(a)
      continue
    }
    if (!allowed[cmd]?.includes(a)) throw Error('Unexpected option ' + a)
    opt[a] = true
    if (['--from', '--logs', '--transcript', '--days', '--cap', '--project', '--id'].includes(a)) {
      if (!args[++i] || args[i].startsWith('--')) throw Error('Missing value for ' + a)
      opt[a] = args[i]
    }
  }
  if (cmd === 'scan' && pos.length === 1 && /^\d+$/.test(pos[0])) pos.unshift(undefined)
  if (cmd === 'ui') {
    const overview = !!opt['--overview']
    if (overview && (pos.length || opt['--project'])) throw Error('Choose --overview or a project')
    const desktop = pos.includes('--desktop')
    if (desktop) {
      pos.splice(pos.indexOf('--desktop'), 1)
      if (opt['--logs'] || !opt['--project']) throw Error('Use --desktop with --project only')
    }
    const demo = pos.length === 1 && pos[0] === '--demo'
    if (
      (demo && (opt['--project'] || opt['--logs'])) ||
      (!demo && !overview && (pos.length || !opt['--project']))
    )
      throw Error('Use ui --overview, ui --demo or ui --project DIR [--logs PATH | --desktop]')
    const { url, server } = await require('./ui.cjs').start({
      desktop,
      overview,
      demo,
      project: opt['--project'],
      logs: opt['--logs'],
    })
    if (process.env.TOKENBRAKE_LAUNCHER === '1') {
      process.stdin.resume()
      process.stdin.once('end', () => server.close())
      server.once('close', () => process.stdin.pause())
    }
    return emit(
      json
        ? { url }
        : 'TokenBrake · 请在本机浏览器打开以下私密链接，勿分享。按 Ctrl+C 退出。\n' + url,
    )
  }
  const [arg, value] = pos
  if (
    pos.length >
    ({
      bootstrap: 1,
      scan: 2,
      replay: 2,
      grant: 2,
      config: 1,
      install: 1,
      clean: 1,
      gc: 1,
      history: 1,
    }[cmd] || 0)
  )
    throw Error(help)
  if (cmd === 'version' || cmd === '--version' || cmd === '-v')
    return emit({ version: require('../package.json').version, node: process.versions.node })
  if (cmd === 'fingerprint') {
    if (!opt['--rotate'])
      throw Error('Use fingerprint --rotate to replace the local duplicate-analysis key.')
    require('./records.cjs').rotateFingerprint()
    return emit({ rotated: true, message: 'Old fingerprint caches will be rebuilt when scanned.' })
  }
  if (cmd === 'scan' || cmd === 'replay') {
    if (opt['--days'] && cmd === 'scan' && value !== undefined)
      throw Error('Specify the window only once')
    if (opt['--all'] && (opt['--days'] || (cmd === 'scan' && value !== undefined)))
      throw Error('Choose --all or a day window')
    if (opt['--share-safe'] && opt['--names']) throw Error('Choose --share-safe or --names')
    const scan = cmd === 'scan'
    if (!scan && !arg) throw Error(help)
    const days = positive(opt['--days'] ?? (scan ? value : undefined) ?? 30)
    const limit = cap(opt['--cap'] ?? (scan ? undefined : value))
    let result = await require('./audit.cjs').audit(arg, {
      days,
      limit,
      all: opt['--all'],
      names: opt['--names'],
      follow: opt['--follow-symlinks'],
      cache: opt['--cache'],
    })
    if (opt['--share-safe']) result = require('./report.cjs').redact(result)
    const { rows, ...stats } = result
    const summary = {
      ...stats,
      sessions: rows.length,
      requests: rows.reduce((n, r) => n + r.calls, 0),
      over: rows.reduce((n, r) => n + r.over, 0),
    }
    const file = scan ? require('./report.cjs').report(result) : undefined
    if (json) emit({ ...summary, rows, file: result.shared ? path.basename(file) : file })
    else {
      console.table(
        rows
          .slice(0, 10)
          .map(({ id, messages, calls, over, total }) =>
            result.shared ? { id, calls, over } : { id, messages, calls, over, total },
          ),
      )
      console.log(JSON.stringify(summary))
      if (file) console.log(file)
    }
    if (result.failed) process.exitCode = 1
    return
  }
  if ((opt['--id'] && opt['--original']) || (opt['--dry-run'] && opt['--apply']))
    throw Error('Choose one action')
  if (['install', 'uninstall', 'restore', 'backups'].includes(cmd)) {
    if (cmd === 'install') {
      const file = settings.locate(opt['--project'])
      settings.plan(
        fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
        file,
        'install',
        arg,
      )
      cap(arg)
      require('./budget.cjs').load()
      require('./db.cjs').preflight()
      if (!opt['--dry-run']) require('./db.cjs').open(() => {})
    }
    const messages = [],
      log = console.log
    if (json) console.log = (...a) => messages.push(a.join(' '))
    try {
      settings.edit(
        cmd,
        arg,
        opt['--project'],
        opt['--dry-run'],
        opt['--original'] ? 'original' : opt['--id'],
      )
    } finally {
      console.log = log
    }
    if (json) emit({ messages })
    return
  }
  if (cmd === 'config')
    return console.log(JSON.stringify({ hooks: settings.handlers(arg) }, null, 2))
  if (cmd === 'doctor') {
    const result = doctor(opt['--project'], opt['--repair'], opt['--live'], opt['--metering'])
    const evidence = require('./evidence.cjs')
    if (opt['--probe']) {
      const runs = evidence.probe()
      const valid = runs.every((r) => r.valid)
      result.checks.push({ name: 'isolatedProbe', status: valid ? 'ok' : 'error', detail: runs })
      if (!valid) result.ok = false
    }
    if (opt['--transcript']) {
      try {
        const detail = await evidence.reconcile(opt['--transcript'])
        const gaps =
          detail.unmatched || detail.skipped || detail.possibleDrift.length || !detail.matched
        result.checks.push({ name: 'last24h', status: gaps ? 'warning' : 'ok', detail })
      } catch (e) {
        result.ok = false
        result.checks.push({ name: 'last24h', status: 'error', detail: e.code || e.message })
      }
    }
    if (!result.ok) process.exitCode = 1
    return emit(
      json
        ? result
        : opt['--metering'] || opt['--probe'] || opt['--transcript']
          ? JSON.stringify(result.checks, null, 2)
          : result.checks,
    )
  }
  if (cmd === 'grant' && json) throw Error('Grant requires interactive mode')
  if (cmd === 'grant') return emit(await history.grant(arg, value))
  if (cmd === 'migrate') return emit(maintenance.migrate(!!opt['--apply']))
  if (cmd === 'clean' || cmd === 'gc')
    return emit(maintenance.gc(positive(arg ?? 90), !!opt['--apply'], cmd === 'clean', opt))
  if (cmd === 'limits') {
    if (opt['--from'])
      return emit(require('./limits-editor.cjs').importRules(opt['--from'], !!opt['--apply']))
    if (opt['--apply']) throw Error('Specify --from candidate.json')
    const budget = require('./budget.cjs')
    return emit({ file: budget.file, limits: budget.load() })
  }
  if (cmd === 'history')
    return emit(
      history.read(positive(arg ?? 7)).map((r) => ({
        ...r,
        ...require('./decisions.cjs').classify(r.reason),
        time: new Date(r.time).toISOString(),
      })),
    )
  if (cmd === 'status') return emit(history.status())
  if (cmd === 'demo') {
    const demo = []
    for (let i = 1; i <= 5; i++) {
      const event = {
        session_id: 'demo',
        tool_name: require('./policy.cjs').tools[0],
        tool_use_id: String(i),
      }
      demo.push({ request: i, result: history.record(event, 2) ? 'BLOCKED' : 'PASS' })
    }
    return emit(demo)
  }
  if (cmd === 'bootstrap' || cmd === 'meter') {
    const budget = require('./budget.cjs'),
      limits = budget.load(),
      store = require('./db.cjs')
    if (cmd === 'bootstrap') {
      if (!arg) throw Error('Specify a transcript.jsonl file')
      return emit(
        store.open((db) => {
          const now = Date.now()
          const result = budget.sync(db, path.resolve(arg), limits, now, {
            full: true,
            verifyPolicy: true,
            reset: !!opt['--rescan'],
          })
          const issues = db
            .prepare(
              'SELECT kind,position AS byteOffset,n FROM issues WHERE source=? AND day=? ORDER BY position',
            )
            .all(result.source, budget.clock(limits)(now))
          const gaps = issues.filter((issue) => issueStatus.relevant(issue, limits))
          return { ...result, issues, ready: !result.more && !result.partial && !gaps.length }
        }),
      )
    }
    const raw = fs.readFileSync(0, 'utf8')
    if (!limits.dailyObservedTokens && !limits.dailyEstimatedUSD) return
    const event = JSON.parse(raw)
    if (!settings.samples.includes(event.hook_event_name)) throw Error('Unsupported metering event')
    const files = new Set([event.transcript_path, event.agent_transcript_path].filter(Boolean))
    if (!files.size) throw Error('Missing transcript path')
    for (const file of files) {
      try {
        const r = store.open((db) => {
          const result = budget.sync(db, file, limits, Date.now(), {
            full: event.hook_event_name === 'Stop',
            verifyPolicy: true,
          })
          db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run(
            'sample:' + event.hook_event_name,
            String(Date.now()),
          )
          return result
        })
        if (r.more) console.error('Incomplete usage. Run bootstrap <file>.')
      } catch (e) {
        console.error('Usage sampling failed:', e.code || e.message)
        process.exitCode = 1
      }
    }
    return
  }
  throw Error(help)
}
