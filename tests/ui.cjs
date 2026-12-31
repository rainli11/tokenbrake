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
