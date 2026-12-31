const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'limits-ui-'))
process.env.BRAKE_HOME = home
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
const { editor } = require('../src/limits-editor.cjs')
const { record } = require('../src/history.cjs')
const budget = require('../src/budget.cjs')
const file = path.join(home, 'usage.jsonl')
const event = (i) => ({
  session_id: 'usage',
  tool_name: 'Agent',
  tool_use_id: String(i),
  transcript_path: file,
  cwd: home,
})
const ui = editor(home)
const plan = (change) => {
  const { revision, values } = ui.state()
  return ui.preview({ revision, values: { ...values, ...change } })
}
const save = (change) => ui.apply(plan(change).id)
test('preview is read only, stale and reused confirmations fail', () => {
  const preview = plan({ globalDailyCalls: 5 })
  assert.ok(!fs.existsSync(budget.file))
  fs.writeFileSync(budget.file, '{"burst":{"calls":10,"seconds":5}}')
  assert.throws(() => ui.apply(preview.id), /改变/)
  assert.throws(() => ui.apply(preview.id), /失效/)
  assert.throws(() => plan({ globalDailyCalls: -1 }))
  assert.throws(() => plan({ dailyEstimatedUSD: 1 }))
  assert.throws(() =>
    plan({
      prices: [
        ['a', [1, 2, 3, 4]],
        ['a', [1, 2, 3, 4]],
      ],
    }),
  )
})
test('shared cap is enforced and settings restore without resetting counters', () => {
  save({ globalDailyCalls: 1 })
  assert.equal(record(event(1), 9), undefined)
  assert.equal(record(event(2), 9), 'globalDailyCalls')
  const p = ui.preview({ revision: ui.state().revision, undo: true })
  const r = ui.apply(p.id)
  assert.equal(r.values.globalDailyCalls, null)
  assert.equal(r.usage.globalDailyCalls, 1)
  assert.equal(budget.load().burst.calls, 10)
})
test('price changes revalue already observed snapshots and update enforcement', () => {
  fs.writeFileSync(
    file,
    [1, 2]
      .map((i) =>
        JSON.stringify({
          type: 'assistant',
          timestamp: new Date().toISOString(),
          message: { id: 'm' + i, model: 'model-x', usage: { input_tokens: 1e6 } },
        }),
      )
      .join('\n'),
  )
  save({ dailyEstimatedUSD: 3, prices: [['model-x', [1, 0, 0, 0]]] })
  assert.equal(record(event(3), 9), undefined)
  const r = save({ prices: [['model-x', [2, 0, 0, 0]]] })
  assert.equal(r.usage.dailyEstimatedUSD, 4)
  assert.equal(record(event(4), 9), 'dailyEstimatedUSD')
  assert.throws(() => save({ prices: [['wrong', [1, 0, 0, 0]]] }), /缺少/)
  assert.equal(ui.state().usage.dailyEstimatedUSD, 4)
  const p = ui.preview({ revision: ui.state().revision, undo: true })
  assert.equal(ui.apply(p.id).usage.dailyEstimatedUSD, 2)
  assert.equal(record(event(4), 9), undefined)
})
test('missing model metadata blocks enabling USD, token rule still works', () => {
  save({ dailyEstimatedUSD: null, dailyObservedTokens: 100 })
  require('../src/db.cjs').write((db) => db.exec('DELETE FROM usage_models'))
  assert.throws(() => save({ dailyEstimatedUSD: 3 }), /缺少/)
  assert.equal(record(event(5), 9), 'dailyObservedTokens')
  const previous = fs.readFileSync(budget.file)
  try {
    fs.writeFileSync(
      budget.file,
      JSON.stringify({ dailyEstimatedUSD: 3, prices: { 'model-x': [1, 0, 0, 0] } }),
    )
    const checks = require('../src/doctor.cjs').doctor(home, true).checks
    assert.ok(
      checks.some((c) => c.name === 'ledger' && c.status === 'error' && c.detail.includes('缺少')),
    )
  } finally {
    fs.writeFileSync(budget.file, previous)
  }
})
test('metering preview estimates cold backlog without writing and recognizes bootstrapped files', () => {
  const store = require('../src/db.cjs')
  const previous = fs.readFileSync(budget.file)
  const fixture = path.join(home, 'pending.jsonl')
  fs.writeFileSync(fixture, '{"type":"user"}\n')
  try {
    const inactive = JSON.parse(previous)
    delete inactive.dailyObservedTokens
    delete inactive.dailyEstimatedUSD
    const raw = JSON.stringify(inactive)
    fs.writeFileSync(budget.file, raw)
    const checked = editor(home, () => [fixture])
    const preview = () => {
      const { revision, values } = checked.state()
      return checked.preview({ revision, values: { ...values, dailyObservedTokens: 100 } })
    }
    const cold = preview().metering
    assert.equal(cold.checked, 1)
    assert.equal(cold.pending, 1)
    assert.equal(cold.pendingBytes, fs.statSync(fixture).size)
    assert.equal(fs.readFileSync(budget.file, 'utf8'), raw)
    assert.equal(
      store.open(
        (db) =>
          db.prepare('SELECT offset FROM cursors WHERE source=?').get(budget.sourceKey(fixture)),
        { readOnly: true },
      ),
      undefined,
    )
    store.open((db) => budget.sync(db, fixture, budget.load(), Date.now(), { full: true }))
    assert.equal(preview().metering.pendingBytes, 0)
    fs.appendFileSync(fixture, '{"type":')
    assert.equal(preview().metering.pending, 1)
  } finally {
    fs.writeFileSync(budget.file, previous)
  }
})
test('invalid fingerprint preserves usage and explicit rotation restores duplicate analysis', () => {
  const records = require('../src/records.cjs')
  const file = path.join(home, 'fingerprint.key')
  records.rotateFingerprint()
  fs.writeFileSync(file, 'bad')
  const row = {
    type: 'assistant',
    sessionId: 'test',
    timestamp: new Date().toISOString(),
    message: {
      id: 'm',
      usage: { input_tokens: 42 },
      content: [{ type: 'tool_use', id: 'a', name: 'Agent', input: { x: 1 } }],
    },
  }
  const damaged = records.normalize(row)
  assert.equal(damaged[4][0], 42)
  assert.equal(damaged[5][0][2], null)
  assert.equal(records.fingerprintUnavailable(), true)
  records.rotateFingerprint()
  assert.match(records.normalize(row)[5][0][2], /^[a-f0-9]{16}$/)
})
test('interrupted limits save restores the correct version and detects missing saved limits', () => {
  const store = require('../src/db.cjs')
  const journal = require('../src/limits-journal.cjs')
  const before = fs.readFileSync(budget.file, 'utf8')
  const after = JSON.stringify({ ...JSON.parse(before), globalDailyCalls: 99 })
  const used = () =>
    store.open((db) => db.prepare('SELECT count(*) AS n FROM slots').get().n, { readOnly: true })
  const slots = used()
  try {
    assert.throws(
      () =>
        store.write((db) => {
          journal.stage(db, 'interrupted-test', before, after)
          throw Error('Interrupted before commit')
        }),
      /Interrupted before commit/,
    )
    assert.equal(fs.readFileSync(budget.file, 'utf8'), after)
    assert.deepEqual(budget.load(), JSON.parse(before))
    assert.equal(fs.readFileSync(budget.file, 'utf8'), before)
    store.write((db) => journal.stage(db, 'committed-test', before, after))
    assert.equal(budget.load().globalDailyCalls, 99)
    assert.equal(fs.existsSync(path.join(home, 'limits.pending.json')), false)
    assert.equal(used(), slots)
    fs.unlinkSync(budget.file)
    assert.throws(() => budget.load(), { code: 'LIMITS_MISSING' })
    assert.match(require('../src/hook.cjs')(JSON.stringify(event(100)), 2), /LIMITS_MISSING/)
    const { doctor } = require('../src/doctor.cjs')
    assert.ok(doctor(home).checks.some((c) => c.name === 'limits' && c.status === 'error'))
  } finally {
    fs.writeFileSync(budget.file, before)
  }
})

test('staged config cannot replace an unrelated external edit', () => {
  const store = require('../src/db.cjs')
  const journal = require('../src/limits-journal.cjs')
  const before = fs.readFileSync(budget.file, 'utf8')
  const pending = path.join(home, 'limits.pending.json')
  try {
    fs.writeFileSync(
      pending,
      JSON.stringify({ id: 'never-committed', before, after: '{"globalDailyCalls":7}' }),
    )
    fs.writeFileSync(budget.file, '{"globalDailyCalls":9}')
    assert.throws(() => budget.load(), /outside TokenBrake/)
    assert.equal(JSON.parse(fs.readFileSync(budget.file)).globalDailyCalls, 9)
    fs.writeFileSync(budget.file, before)
    assert.deepEqual(budget.load(), JSON.parse(before))
    assert.equal(fs.existsSync(pending), false)
  } finally {
    fs.rmSync(pending, { force: true })
    fs.writeFileSync(budget.file, before)
  }
})
