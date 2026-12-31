const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brake ledger - '))
process.env.BRAKE_HOME = dir
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
const db = require('../src/db.cjs'),
  history = require('../src/history.cjs'),
  budget = require('../src/budget.cjs')
const { migrate, gc } = require('../src/maintenance.cjs')
const { doctor } = require('../src/doctor.cjs')
const event = (i) => ({
  tool_name: 'Agent',
  session_id: 'a',
  tool_use_id: String(i),
  hook_event_name: 'PreToolUse',
  permission_mode: 'default',
  cwd: dir,
  transcript_path: path.join(dir, 'test.jsonl'),
})
test('legacy slot import, stale lock ignored and second migration refused', () => {
  const state = require('../src/state.cjs')
  const { hash, sessionKey } = require('../src/policy.cjs')
  const folder = path.join(state.root, sessionKey('a'))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'slot-1'), hash('1'))
  fs.mkdirSync(path.join(dir, 'history', 'active.lock'), { recursive: true })
  const log = path.join(dir, 'history', '2026-01-01.jsonl')
  const entry = {
    tool: 'Agent',
    time: Date.now() - 10 * 86400000,
    session: 'a'.repeat(16),
    request: 'b'.repeat(16),
    project: 'c'.repeat(16),
    decision: 'ALLOW',
  }
  const valid = JSON.stringify(entry) + '\n'
  fs.writeFileSync(log, valid + '{')
  assert.throws(() => migrate(false), /jsonl:2/)
  assert.ok(!fs.existsSync(db.file))
  assert.throws(() => migrate(true), /jsonl:2/)
  fs.writeFileSync(log, valid)
  assert.equal(migrate(false).slots, 1)
  assert.throws(() => history.record(event(2), 2), /migra/i)
  assert.equal(migrate(true).sessions, 1)
  assert.equal(fs.readFileSync(log, 'utf8'), valid)
  assert.equal(
    db.open((c) => c.prepare('SELECT count(*) n FROM events').get().n),
    1,
  )
  assert.throws(() => migrate(true), /refused/)
  history.record(event(1), 2)
  assert.equal(history.status()[0].used, 1)
})
test('journal failure rolls back slot, totals and grant state', () => {
  db.write((c) =>
    c.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    ),
  )
  assert.throws(() => history.record(event(2), 2), /simulated/)
  db.write((c) => c.exec('DROP TRIGGER fail'))
  assert.equal(history.status()[0].used, 1)
  assert.equal(history.record(event(2), 2), undefined)
  assert.equal(history.status()[0].used, 2)
  assert.equal(history.record(event(3), 2), 'session')
})
test('incremental transcript, append, duplicate snapshots and truncation', () => {
  const now = Date.now(),
    file = event(1).transcript_path
  const line = (n) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: new Date(now).toISOString(),
      message: { id: 'same', model: 'fixture', usage: { output_tokens: n } },
    }) + '\n'
  const policy = { prices: { fixture: [0, 100, 0, 0] } }
  fs.writeFileSync(file, line(12))
  db.write((c) => {
    const read = () => budget.observe(c, file, now, policy)
    const apply = () => budget.apply(c, read(), now, policy)
    assert.equal(apply().tokens, 12)
    assert.equal(read().bytes, 0)
    fs.appendFileSync(file, line(15))
    assert.equal(apply().tokens, 15)
    fs.writeFileSync(file, line(18))
    assert.ok(Math.abs(apply().usd - 0.0018) < 1e-12)
  })
})
test('local reset and named project IDs', () => {
  const day = budget.clock({ timezone: 'Asia/Shanghai', dailyReset: '01:00' })
  assert.notEqual(day(Date.parse('2026-01-01T16:59:59Z')), day(Date.parse('2026-01-01T17:00:00Z')))
  const child = path.join(dir, 'nested')
  fs.mkdirSync(path.join(child, '.git'), { recursive: true })
  const ids = { [dir]: 'stable' }
  assert.equal(history.projectKey(child, ids), history.projectKey(dir, ids))
})
test('doctor tolerates invalid JSON, repairs counters, protects recent rows', () => {
  fs.writeFileSync(budget.file, '{')
  assert.equal(doctor(dir).ok, false)
  fs.unlinkSync(budget.file)
  db.write((c) => c.exec('UPDATE sessions SET used=9'))
  assert.ok(doctor(dir, true).checks.some((c) => c.name === 'repair' && c.status === 'ok'))
  assert.equal(history.status()[0].used, 2)
  const before = history.read(30).length
  assert.equal(gc(1, true).events, 1)
  assert.equal(history.read(30).length, before - 1)
})
test('incremental audit cache replaces one path and prices exact model', async () => {
  const src = event(1).transcript_path
  fs.writeFileSync(budget.file, JSON.stringify({ prices: { fixture: [1, 2, 3, 4] } }))
  const { audit } = require('../src/audit.cjs')
  const input =
    JSON.stringify({
      sessionId: 's',
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: { id: '1', model: 'fixture', usage: { input_tokens: 1000000 } },
    }) + '\n'
  fs.writeFileSync(src, input)
  assert.equal((await audit(src, { cache: true })).rows[0].estimatedUSD, 1)
  fs.appendFileSync(src, input)
  await audit(src, { cache: true })
  assert.equal(fs.readdirSync(path.join(dir, 'cache-v3')).length, 1)
})

test('confirmed SQLite grant extends exactly one session', async (t) => {
  const id = history.status()[0].session
  t.mock.method(require('node:readline/promises'), 'createInterface', () => ({
    question: async () => 'GRANT',
    close() {},
  }))
  await history.grant(id, 2, { isTTY: true }, { isTTY: true })
  assert.equal(history.status()[0].extra, 2)
})

test('USD enforcement uses configured per-million rates and refuses missing prices', () => {
  const prices = { fixture: [1, 2, 0.1, 1.25] }
  assert.equal(budget.price([1e6, 1e6, 1e6, 1e6], prices.fixture), 4.35)
  assert.throws(() => budget.validate({ dailyEstimatedUSD: 1 }))
  fs.writeFileSync(budget.file, JSON.stringify({ prices, dailyEstimatedUSD: 0.5 }))
  assert.ok(doctor(dir, true).checks.some((c) => c.name === 'repair' && c.status === 'ok'))
  const src = event(1).transcript_path
  fs.writeFileSync(
    src,
    JSON.stringify({
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: { id: 'usd', model: 'fixture', usage: { input_tokens: 1000000 } },
    }),
  )
  assert.equal(history.record(event(55), 10), 'dailyEstimatedUSD')
})

test('live evidence expires when a handler is installed again', () => {
  const cfg = require('../src/settings.cjs')
  const project = path.join(dir, 'doctor project')
  fs.mkdirSync(project)
  cfg.edit('install', 1, project)
  const file = cfg.locate(project)
  const req = { ...event(300), session_id: 'fresh', cwd: project }
  const model = {
    type: 'assistant',
    timestamp: new Date().toISOString(),
    message: { id: 'demo', model: 'fixture', usage: { input_tokens: 1 } },
  }
  fs.writeFileSync(req.transcript_path, JSON.stringify(model))
  history.record(req, 1)
  assert.ok(doctor(project, false, true).ok)
  const later = new Date(Date.now() + 3000)
  fs.utimesSync(file, later, later)
  assert.equal(doctor(project, false, true).ok, true)
  cfg.edit('install', 2, project)
  assert.equal(doctor(project, false, true).ok, false)
})
test('read-only ledger waits for a writer and reports persistent contention', async () => {
  const { Worker } = require('node:worker_threads')
  for (const delay of [250, 5000]) {
    const gate = new Int32Array(new SharedArrayBuffer(4))
    const worker = new Worker(
      `
      const { workerData } = require('node:worker_threads')
      const { DatabaseSync } = require('node:sqlite')
      const db = new DatabaseSync(workerData.file)
      const gate = new Int32Array(workerData.gate)
      db.exec('PRAGMA busy_timeout=1500; BEGIN EXCLUSIVE')
      Atomics.store(gate, 0, 1)
      Atomics.notify(gate, 0)
      Atomics.wait(gate, 0, 1, workerData.delay)
      db.exec('COMMIT')
      db.close()
    `,
      { eval: true, workerData: { file: db.file, gate: gate.buffer, delay } },
    )
    try {
      assert.notEqual(Atomics.wait(gate, 0, 0, 3000), 'timed-out')
      const read = () =>
        db.open(
          (connection) => {
            assert.equal(connection.prepare('PRAGMA query_only').get().query_only, 1)
            return connection.prepare('SELECT count(*) AS value FROM meta').get().value
          },
          { readOnly: true },
        )
      const started = performance.now()
      if (delay < 1000) {
        assert.ok(Number.isInteger(read()))
        assert.ok(performance.now() - started >= 100)
      } else {
        assert.throws(read, { code: 'BUSY' })
        assert.ok(performance.now() - started >= 1000)
      }
    } finally {
      Atomics.store(gate, 0, 2)
      Atomics.notify(gate, 0)
      await worker.terminate()
    }
  }
})
test('missing initialized ledger is reported and never silently recreated', () => {
  const backup = db.file + '.test-backup'
  fs.renameSync(db.file, backup)
  try {
    assert.throws(() => history.read(), { code: 'LEDGER_MISSING' })
    assert.throws(() => db.preflight(), { code: 'LEDGER_MISSING' })
    assert.throws(() => db.write(() => {}), { code: 'LEDGER_MISSING' })
    assert.match(require('../src/hook.cjs')(JSON.stringify(event(99)), 2), /LEDGER_MISSING/)
    assert.equal(fs.existsSync(db.file), false)
  } finally {
    fs.renameSync(backup, db.file)
  }
})
