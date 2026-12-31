const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'health-'))
process.env.BRAKE_HOME = home
test.after(() => fs.rmSync(home, { recursive: true, force: true }))
const { gc } = require('../src/maintenance.cjs')
const { classify } = require('../src/decisions.cjs')
const { reconcile } = require('../src/evidence.cjs')
const { record } = require('../src/history.cjs')
const { audit } = require('../src/audit.cjs')
const settings = require('../src/settings.cjs')
const { doctor } = require('../src/doctor.cjs')
const file = path.join(home, 'fixture.jsonl')
test('only actual limits display quota errors', () => {
  for (const reason of [
    'metering backlog',
    'request ID reused',
    'transcript unavailable',
    'model missing price',
    'policy changed',
    'BUSY',
    'invalid JSON',
  ]) {
    assert.doesNotMatch(classify(reason).message, /limit reached/)
  }
  assert.equal(classify('session').code, 'LIMIT_REACHED')
})
test('recent drift and unmatched known tools are separate', async () => {
  record({ session_id: 's', tool_name: 'Agent', tool_use_id: '0' }, 2)
  const content = ['Agent', 'Task', 'SpawnAgent', 'Read'].map((name, i) => ({
    name,
    type: 'tool_use',
    id: String(i),
  }))
  const line = JSON.stringify({
    sessionId: 's',
    type: 'assistant',
    timestamp: new Date().toISOString(),
    message: { content },
  })
  fs.writeFileSync(file, line + '\n' + line)
  assert.deepEqual(await reconcile(file), {
    matched: 1,
    unmatched: 1,
    possibleDrift: ['SpawnAgent'],
    skipped: 0,
  })
})
test('skip oversized line without losing following records', async () => {
  fs.appendFileSync(
    file,
    '\n' +
      'x'.repeat(9 * 1024 * 1024) +
      '\n' +
      JSON.stringify({ sessionId: 'two', type: 'assistant', message: { id: '2' } }),
  )
  const result = await audit(file, { all: true })
  assert.equal(result.rows.length, 2)
  assert.equal(result.oversized, 1)
})
test('backup retention and optional cleanup', () => {
  const folder = path.join(home, 'backups', 'a'.repeat(16))
  fs.mkdirSync(folder, { recursive: true })
  const old = (n) => {
    fs.writeFileSync(n, 'test')
    fs.utimesSync(n, 1, 1)
  }
  for (let i = 10; i < 23; i++) old(path.join(folder, i + '-aaa.bak'))
  const report = path.join(home, 'reports', 'tokenbrake-123.html')
  fs.mkdirSync(path.dirname(report))
  old(report)
  for (const n of [1, 2]) old(path.join(home, 'repair-' + n + '.sqlite'))
  gc(90, false)
  assert.equal(fs.readdirSync(folder).length, 13)
  gc(90, true)
  assert.equal(fs.readdirSync(folder).length, 11)
  assert.ok(fs.existsSync(path.join(folder, '10-aaa.bak')))
  assert.ok(fs.existsSync(report))
  gc(90, true, false, { '--backups': true })
  assert.equal(fs.readdirSync(folder).length, 0)
  gc(90, true, false, { '--reports': true, '--snapshots': true })
  assert.ok(!fs.existsSync(report))
  assert.ok(fs.existsSync(path.join(home, 'repair-2.sqlite')))
  assert.ok(!fs.existsSync(path.join(home, 'repair-1.sqlite')))
})
test('alternate runtime is checked without executing it', () => {
  settings.edit('install', 2, home)
  const cfg = settings.locate(home),
    data = JSON.parse(fs.readFileSync(cfg))
  const exe = path.join(home, path.basename(process.execPath))
  fs.writeFileSync(exe, '', { mode: 0o755 })
  data.hooks.PreToolUse[0].hooks[0].command = data.hooks.PreToolUse[0].hooks[0].command.replace(
    /^"[^"]+"/,
    () => JSON.stringify(exe.replaceAll('\\', '/')),
  )
  fs.writeFileSync(cfg, JSON.stringify(data))
  const r = doctor(home)
  assert.ok(r.configurationOK)
  assert.equal(r.enforcement, 'unverified')
  assert.ok(r.checks.some((c) => c.name === 'runtime' && c.status === 'warning'))
  fs.unlinkSync(exe)
  assert.equal(doctor(home).configurationOK, false)
})

test('project aliases share the installed handler project', (t) => {
  const { projectKey } = require('../src/history.cjs')
  const real = path.join(home, 'real')
  const alias = path.join(home, 'alias')
  fs.mkdirSync(path.join(real, '.git'), { recursive: true })
  try {
    fs.symlinkSync(real, alias, 'junction')
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('Link unavailable')
    throw e
  }
  assert.equal(projectKey(real), projectKey(alias))
  assert.equal(projectKey(real, { [alias]: 'fixed' }), projectKey(alias, { [real]: 'fixed' }))
})
test('audit warns about unfamiliar assistant fields on each cached scan', async () => {
  const fixture = path.join(home, 'shape.jsonl')
  const timestamp = new Date().toISOString()
  fs.writeFileSync(
    fixture,
    [
      {
        type: 'assistant',
        sessionId: 'shape',
        timestamp,
        message: { id: 'a', usage: { input_tokens: 11 } },
      },
      {
        type: 'assistant',
        sessionId: 'shape',
        timestamp,
        message: { id: 'b', usage: { tokens_in: 99 } },
      },
      { type: 'event', message: { role: 'assistant', usage: { tokens_in: 22 } } },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n'),
  )
  for (let i = 0; i < 2; i++) {
    const result = await audit(fixture, { cache: true })
    assert.equal(result.shapeGaps, 2)
    assert.equal(result.assistantShapes, 3)
    assert.equal(result.rows[0].input, 11)
    assert.equal(result.cached, i)
  }
})

test('probe flags startup failures and checks both outcomes', (t) => {
  const mock = t.mock.method(require('node:child_process'), 'spawnSync', () => ({
    status: null,
    error: { code: 'EPERM' },
  }))
  const { probe } = require('../src/evidence.cjs')
  assert.ok(probe().every((r) => r.error === 'EPERM' && !r.valid))
  let i = 0
  mock.mock.mockImplementation(() => ({
    status: 0,
    stderr: '',
    stdout: i++
      ? JSON.stringify({
          hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: 'LIMIT_REACHED',
          },
        })
      : '',
  }))
  assert.deepEqual(
    probe().map((r) => r.valid),
    [true, true],
  )
})
