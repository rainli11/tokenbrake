const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brake-reliable-'))
process.env.BRAKE_HOME = home
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
const db = require('../src/db.cjs')
const budget = require('../src/budget.cjs')
const editor = require('../src/limits-editor.cjs').editor(home)
const { record } = require('../src/history.cjs')
const { audit } = require('../src/audit.cjs')
const file = path.join(home, 'fixture.jsonl')
const now = Date.now()
const set = (limits) => fs.writeFileSync(budget.file, JSON.stringify(limits))
const call = (id) =>
  record(
    { session_id: 's', tool_use_id: id, tool_name: 'Agent', cwd: home, transcript_path: file },
    99,
    now,
  )
const row = (sessionId, input_tokens, model = 'new') =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(now).toISOString(),
    sessionId,
    message: { id: 'shared', model, usage: { input_tokens } },
  }) + '\n'

test('v1 and v2 upgrade preserves old records and creates all tables', () => {
  db.write((c) => c.exec("INSERT INTO sessions(id,used,extra,updated) VALUES('old',1,3,0)"))
  for (const version of [1, 2]) {
    db.write((c) => {
      c.exec('DROP TABLE observation_time; DROP TABLE policy_commit; DROP TABLE usage_models')
      if (version === 1) c.exec('DROP TABLE issues; DROP TABLE identities')
      c.exec('PRAGMA user_version=' + version)
    })
    db.open((c) => {
      assert.equal(c.prepare('PRAGMA user_version').get().user_version, 3)
      assert.equal(c.prepare("SELECT extra FROM sessions WHERE id='old'").get().extra, 3)
      assert.equal(c.prepare('SELECT count(*) AS n FROM policy_commit').get().n, 0)
    })
  }
})
test('audit and ledger reconcile duplicate snapshots; missing prices affect only USD', async () => {
  const prices = { known: [1, 0, 0, 0] }
  set({ dailyObservedTokens: 20, prices })
  fs.writeFileSync(file, row('s', 3) + row('fork', 4))
  assert.equal(call('one'), undefined)
  assert.equal(editor.state().usage.gaps, 0)
  const report = await audit(file, { all: true })
  assert.equal(
    report.rows.reduce((sum, r) => sum + r.total, 0),
    4,
  )
  assert.equal(editor.state().usage.dailyObservedTokens, 4)
  set({
    dailyObservedTokens: 20,
    dailyEstimatedUSD: 1,
    prices: { ...prices, new: [1, 0, 0, 0] },
    missingPricePolicy: 'warn',
  })
  assert.equal(call('two'), undefined)
  set({ dailyObservedTokens: 20, dailyEstimatedUSD: 1, prices, missingPricePolicy: 'warn' })
  assert.equal(call('three'), undefined)
  assert.equal(editor.state().usage.gaps, 1)
  set({ dailyObservedTokens: 4, dailyEstimatedUSD: 1, prices, missingPricePolicy: 'warn' })
  assert.equal(call('four'), 'dailyObservedTokens')
  fs.appendFileSync(file, 'bad json\n')
  assert.match(call('five'), /invalid JSON/)
})

test('new ledgers warn on unknown rates while explicit strict still blocks', () => {
  db.write((c) => c.exec("DELETE FROM meta WHERE k='legacyPricing'"))
  const cfg = { dailyEstimatedUSD: 1, prices: { known: [1, 0, 0, 0] } }
  set(cfg)
  fs.writeFileSync(file, row('s', 5))
  assert.equal(call('restored'), undefined)
  set({ ...cfg, missingPricePolicy: 'strict' })
  assert.match(call('strict'), /missing price/)
  set({ ...cfg, prices: { new: [1, 0, 0, 0] } })
  assert.equal(call('fixed'), undefined)
  assert.equal(editor.state().usage.gaps, 0)
})
test('a clock migration moves timed volume once and keeps session counts', () => {
  const offset = new Date(now).getUTCHours()
  const cfg =
    offset < 23 ? { dailyReset: '23:00' } : { timezone: 'Pacific/Honolulu', dailyReset: '22:00' }
  set({ ...cfg, dailyObservedTokens: 5 })
  assert.equal(call('clock'), 'dailyObservedTokens')
  assert.equal(editor.state().usage.dailyObservedTokens, 5)
  set({ dailyObservedTokens: 5 })
  assert.equal(call('reverse'), 'dailyObservedTokens')
  assert.equal(editor.state().usage.dailyObservedTokens, 5)
})

test('project mapping does not erase the shared global count', () => {
  const count = editor.state().usage.globalDailyCalls
  set({ projectIds: { [home]: 'renamed' }, globalDailyCalls: count })
  assert.equal(call('changed-project'), 'globalDailyCalls')
  assert.equal(editor.state().usage.globalDailyCalls, count)
  assert.equal(editor.state().usage.projectChanged, true)
})
test('uninstall preserves another tool even if it carries a similar argument', () => {
  const settings = require('../src/settings.cjs')
  const hooks = settings.handlers(1)
  const other = { ...hooks.PreToolUse[0].hooks[0], statusMessage: 'Other' }
  hooks.PreToolUse[0].hooks.push(other)
  const left = JSON.parse(settings.plan(JSON.stringify({ hooks }), 'example', 'uninstall'))
  assert.deepEqual(left.hooks.PreToolUse[0].hooks, [other])
})
