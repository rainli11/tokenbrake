const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'meter space-'))
process.env.BRAKE_HOME = home
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
const budget = require('../src/budget.cjs'),
  store = require('../src/db.cjs')
const { record, read } = require('../src/history.cjs')
const file = path.join(home, 'example.jsonl'),
  now = Date.now()
const limits = { dailyObservedTokens: 1000 }
fs.writeFileSync(budget.file, JSON.stringify(limits))
const line = (id, t = now) =>
  JSON.stringify({
    type: 'assistant',
    sessionId: 's',
    timestamp: new Date(t).toISOString(),
    message: { id, model: id === 'price' ? undefined : 'known', usage: { input_tokens: 3 } },
  }) + '\n'
const call = (id, input = {}) =>
  record(
    {
      tool_name: 'Agent',
      session_id: 's',
      tool_use_id: id,
      tool_input: input,
      transcript_path: file,
    },
    99,
    now,
  )
test('partial tail completes and admitted retry bypasses damaged records', () => {
  fs.writeFileSync(file, line('m') + line('n').slice(0, 10))
  assert.equal(call('a'), undefined)
  fs.appendFileSync(file, line('n').slice(10) + 'oops\n')
  assert.match(call('b'), /invalid JSON/)
  assert.equal(call('a'), undefined)
  assert.equal(read().at(-1).decision, 'RETRY')
  assert.match(call('a', { other: true }), /reused/)
  store.open((db) => {
    assert.equal(budget.observe(db, file, now, limits).bytes, 0)
    assert.equal(budget.volume(db, budget.clock()(now)).tokens, 6)
  })
  fs.writeFileSync(budget.file, JSON.stringify({ ...limits, meteringErrorPolicy: 'warn' }))
  assert.equal(call('c'), undefined)
  fs.writeFileSync(file, line('m') + line('n'))
  store.open((db) => budget.sync(db, file, limits, now, { full: true, reset: true }))
  fs.writeFileSync(budget.file, JSON.stringify(limits))
  assert.equal(call('d'), undefined)
})
test('cursor race retries outside write transaction and charges the correct day', (t) => {
  const observe = budget.apply
  const old = now - 86400000
  fs.appendFileSync(file, line('yesterday', old))
  const original = store.transaction
  let once = true
  t.mock.method(store, 'transaction', (db, fn) => {
    if (once) {
      once = false
      fs.appendFileSync(file, line('new'))
      original(db, () => observe(db, budget.observe(db, file, now, limits), now, limits))
    }
    return original(db, fn)
  })
  assert.equal(call('race'), undefined)
  store.open((db) => {
    assert.equal(budget.volume(db, budget.clock()(old)).tokens, 3)
    assert.equal(budget.volume(db, budget.clock()(now)).tokens, 9)
  })
})
test('more than 256 MiB progresses and resumes without rereading committed bytes', () => {
  const chunk = JSON.stringify({ type: 'user', content: 'x'.repeat(1024 * 1024) }) + '\n'
  for (let i = 0; i < 256; i++) fs.appendFileSync(file, chunk)
  fs.appendFileSync(file, line('last'))
  assert.match(call('cold'), /metering backlog/)
  store.open((db) => {
    const offset = db.prepare('SELECT offset FROM cursors').get().offset
    assert.ok(offset < 1024 * 1024, 'admission leaves large lines to bootstrap')
    const r = budget.sync(db, file, limits, now, { full: true })
    assert.equal(r.offset, fs.statSync(file).size)
    assert.equal(budget.volume(db, budget.clock()(now)).tokens, 12)
  })
  assert.equal(call('cold'), undefined)
})
test('share output contains only counts and neutral identifiers', async () => {
  const { redact, render } = require('../src/report.cjs')
  const data = redact(await require('../src/audit.cjs').audit('--demo'))
  assert.doesNotMatch(
    JSON.stringify(data) + render(data),
    /USD|tokens|avg|forecast|estimated|fingerprint|input|output|daily/i,
  )
  assert.match(render(data), /delegations.csv/)
})
test('registry and matchers agree', () => {
  const policy = require('../src/policy.cjs')
  const hooks = require('../src/settings.cjs').handlers(1)
  for (const name of [...policy.tools, 'Read', 'Shell', 'AgentX']) {
    for (const hook of [hooks.PreToolUse, hooks.PostToolUse])
      assert.equal(new RegExp(hook[0].matcher).test(name), policy.isDelegationTool(name))
  }
})

test('price gaps advance and clear after targeted rescan', () => {
  const options = { dailyEstimatedUSD: 5, prices: { known: [1, 1, 1, 1] } }
  fs.writeFileSync(budget.file, JSON.stringify(options))
  const repaired = require('../src/doctor.cjs').doctor(home, true)
  assert.ok(repaired.checks.some((c) => c.name === 'repair' && c.status === 'ok'))
  fs.writeFileSync(file, line('price'))
  assert.match(call('price'), /missing price/)
  store.open((db) => {
    assert.equal(budget.observe(db, file, now, options).bytes, 0)
    fs.writeFileSync(file, line('price').replace('"usage"', '"model":"known","usage"'))
    budget.sync(db, file, options, now, { full: true, reset: true })
  })
  assert.equal(call('price'), undefined)
})
test('report day uses configured timezone and reset', async () => {
  fs.writeFileSync(budget.file, JSON.stringify({ timezone: 'Asia/Shanghai', dailyReset: '01:00' }))
  fs.writeFileSync(file, line('reset', Date.parse('2026-01-01T17:01:00Z')))
  const { daily } = await require('../src/audit.cjs').audit(file, { all: true })
  assert.deepEqual(Object.keys(daily), ['2026-01-02'])
})

test('client dispatch before transcript creation retries briefly', (t) => {
  const late = path.join(home, 'late.jsonl')
  let waits = 0
  t.mock.method(Atomics, 'wait', () => {
    waits++
    fs.writeFileSync(late, line('late'))
  })
  store.open((db) => {
    const opts = { dailyEstimatedUSD: 5, prices: { known: [1, 1, 1, 1] } }
    assert.ok(budget.sync(db, late, opts, now).offset > 0)
  })
  assert.equal(waits, 1)
})
