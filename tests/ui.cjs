const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brake-ui-'))
process.env.BRAKE_HOME = home
const { start } = require('../src/ui.cjs')
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
test('loopback UI only accepts local authenticated requests and single-use previews', async (t) => {
  const { server, url } = await start({ demo: true })
  t.after(() => server.close())
  const { origin, hash } = new URL(url)
  const headers = {
    'Content-Type': 'application/json',
    Origin: origin,
    Authorization: 'Bearer ' + hash.slice(1),
  }
  const post = (route, body = {}, extra = {}) =>
    fetch(origin + '/' + route, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  assert.equal(server.address().address, '127.0.0.1')
  const page = await (await fetch(origin)).text()
  assert.ok(!page.includes(hash.slice(1)))
  new (require('node:vm').Script)(page.split('<script>')[1].split('</script>')[0])
  assert.equal((await post('state', {}, { Origin: 'https://example.org' })).status, 403)
  assert.equal((await post('apply', {}, { Authorization: '' })).status, 403)
  const audit = await (await post('audit', { days: 30 })).json()
  assert.equal(audit.demo, true)
  assert.equal(audit.rows.length, 5)
  assert.equal((await post('preview', { action: 'install', limit: 100 })).status, 400)
  const preview = async () => (await post('preview', { action: 'install', limit: 3 })).json()
  const a = await preview()
  const file = path.join(home, 'demo-project', '.claude', 'settings.local.json')
  assert.ok(!fs.existsSync(file))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{"other":1}')
  assert.equal((await post('apply', { id: a.id })).status, 400)
  const b = await preview()
  assert.equal((await (await post('apply', { id: b.id, limit: 99 })).json()).limit, 3)
  assert.equal((await post('apply', { id: b.id })).status, 400)
  const c = await (await post('preview', { action: 'uninstall' })).json()
  assert.equal((await (await post('apply', { id: c.id })).json()).limit, null)
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { other: 1 })
})

test('budget API previews, applies and restores the demo estimate', async (t) => {
  const { server, url } = await start({ demo: true })
  t.after(() => server.close())
  const { origin, hash } = new URL(url)
  async function request(route, payload = {}) {
    const r = await fetch(origin + '/' + route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: 'Bearer ' + hash.slice(1),
      },
      body: JSON.stringify(payload),
    })
    const result = await r.json()
    assert.equal(r.status, 200, result.error)
    return result
  }
  const cost = async () =>
    (await request('audit', { days: 30 })).rows.reduce((n, r) => n + r.estimatedUSD, 0)
  const before = await cost()
  const current = await request('limits')
  current.values.prices[0][1][0] = 20
  current.values.dailyEstimatedUSD = 2
  const p = await request('limits/preview', current)
  assert.equal(await cost(), before)
  const applied = await request('limits/apply', { id: p.id })
  assert.ok((await cost()) > before)
  const undo = await request('limits/preview', { revision: applied.revision, undo: true })
  await request('limits/apply', { id: undo.id })
  assert.equal(await cost(), before)
})

test('console accepts price files and rejects invalid prices before import', () => {
  const page = require('../src/ui.cjs').template()
  const body = page.slice(
    page.indexOf('function priceRows('),
    page.indexOf("$('importRates').onclick"),
  )
  const parse = require('node:vm').runInNewContext(body + ';priceRows', { tr: (_, en) => en })
  assert.equal(parse('{"prices":{"demo":[1,2,3,4]}}')[0][0], 'demo')
  assert.equal(parse('{"model":[0,0,0,0]}')[0][1][2], 0)
  for (const value of [
    {},
    { m: [-1, 0, 0, 0] },
    { m: [1, 2] },
    { m: [1, 2, 3, null] },
    Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i, [1, 1, 1, 1]])),
  ])
    assert.throws(() => parse(JSON.stringify(value)))
})
test('budget summary distinguishes missing, approaching and reached limits', () => {
  const page = require('../src/ui.cjs').template()
  const body = page.slice(
    page.indexOf('const liveRules='),
    page.indexOf('async function refreshLedger'),
  )
  const el = { dataset: {} }
  const track = require('node:vm').runInNewContext(body + ';tracking', {
    state: { demo: false },
    tr: (_, en) => en,
    text() {},
    fmt: String,
    $: () => el,
  })
  for (const [value, expected] of [
    [null, 1],
    [7, 0],
    [8, 2],
    [10, 3],
  ]) {
    track({ values: { globalDailyCalls: 10 }, usage: { globalDailyCalls: value } })
    assert.equal(el.dataset.level, expected)
  }
})

test('price limits use the same validator in the browser and server', () => {
  const validate = require('../src/validate-input.cjs')
  assert.ok(require('../src/ui.cjs').template().includes(validate.toString()))
  const rates = [1, 2, 3, 4]
  assert.doesNotThrow(() => validate({ prices: [['sample', rates]] }))
  for (const prices of [
    Array.from({ length: 201 }, (_, i) => [String(i), rates]),
    [['x'.repeat(257), rates]],
    [
      ['a', rates],
      ['a', rates],
    ],
    Array.from({ length: 200 }, (_, i) => ['中'.repeat(200) + i, rates]),
  ]) {
    assert.throws(() => validate({ prices }))
  }
})

test('worker cancellation keeps management API responsive and allows another audit', async (t) => {
  const { server, url } = await start({ demo: true })
  t.after(() => server.close())
  const { origin, hash } = new URL(url)
  const post = (route, body = {}) =>
    fetch(origin + '/' + route, {
      method: 'POST',
      headers: {
        Origin: origin,
        Authorization: 'Bearer ' + hash.slice(1),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  const run = post('audit', { days: 30 })
  const cancelled = await (await post('audit/cancel')).json()
  const response = await run
  if (cancelled.cancelled) assert.match((await response.json()).error, /cancelled/)
  else assert.equal(response.status, 200)
  assert.equal((await post('limits')).status, 200)
  assert.equal((await post('audit', { days: 7 })).status, 200)
})
test('overview analyzes recent logs without exposing mutation endpoints', async (t) => {
  const logs = path.join(home, 'overview.jsonl')
  const timestamp = new Date().toISOString()
  fs.writeFileSync(
    logs,
    JSON.stringify({
      type: 'assistant',
      timestamp,
      sessionId: 'example',
      message: {
        id: 'a',
        usage: { input_tokens: 7 },
        content: [1, 2].map((id) => ({
          type: 'tool_use',
          name: 'Agent',
          id: String(id),
          input: { topic: 'demo' },
        })),
      },
    }),
  )
  const { server, url } = await start({ overview: true, logs })
  t.after(() => server.close())
  const { origin, hash } = new URL(url)
  const post = (route, body = {}) =>
    fetch(origin + '/' + route, {
      method: 'POST',
      headers: {
        Origin: origin,
        Authorization: 'Bearer ' + hash.slice(1),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  assert.equal((await (await post('state')).json()).overview, true)
  for (const route of ['limits', 'limits/apply', 'preview', 'apply'])
    assert.equal((await post(route)).status, 403)
  const result = await (await post('audit', { days: 30 })).json()
  assert.equal(result.rows[0].delegationRepeats, 1)
  assert.equal(result.rows[0].total, 7)
  assert.equal(result.cached, 0)
})
