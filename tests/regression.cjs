const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brake-regression-'))
process.env.BRAKE_HOME = home
test.after(() => fs.rmSync(home, { recursive: true }))
const { audit } = require('../src/audit.cjs')
const { edit, plan } = require('../src/settings.cjs')
const { sessionKey } = require('../src/policy.cjs')
test('restore is explicit, stable and preserves other settings', () => {
  const project = path.join(home, 'project')
  fs.mkdirSync(project)
  const file = path.join(project, '.claude', 'settings.local.json')
  edit('install', 2, project, true)
  assert.ok(!fs.existsSync(file))
  edit('install', 2, project)
  edit('install', 3, project)
  const folder = path.join(home, 'backups', sessionKey(fs.realpathSync(file)))
  const id = fs.readdirSync(folder).sort()[1]
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), custom: 123 }))
  edit('restore', null, project, false, id)
  assert.match(fs.readFileSync(file, 'utf8'), /hook 2 /)
  for (let i = 0; i < 2; i++) edit('restore', null, project, false, 'original')
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { custom: 123 })
  const other = JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: '^(Agent|Task)$',
          hooks: [{ type: 'command', command: 'echo --tokenbrake-v2' }],
        },
      ],
    },
  })
  assert.equal(plan(other, 'f', 'uninstall'), other)
})
test('canonical fingerprints and corrupt cache recovery', async () => {
  const file = path.join(home, 'demo.jsonl')
  fs.writeFileSync(
    file,
    [0, 1, 2, 3]
      .map((i) =>
        JSON.stringify({
          type: 'assistant',
          sessionId: 's',
          cwd: '/private/example',
          message: {
            id: String(i),
            content: [
              {
                type: 'tool_use',
                id: String(i),
                name: 'Agent',
                input: i === 3 ? { b: 2, a: 1 } : { a: 1, b: 2 },
              },
            ],
          },
        }),
      )
      .join('\n'),
  )
  const opt = { cache: true, all: true }
  const result = await audit(file, opt)
  assert.equal(result.rows[0].delegationRepeats, 3)
  const dir = path.join(home, 'cache-v3')
  fs.writeFileSync(path.join(dir, fs.readdirSync(dir)[0]), '{}\n')
  const rebuilt = await audit(file, opt)
  assert.deepEqual(rebuilt.rows, result.rows)
  assert.equal(rebuilt.shapeGaps, 4)
  assert.equal(rebuilt.cached, 0)
  assert.equal((await audit(file, opt)).cached, 1)
  assert.equal((await audit(file, { ...opt, names: true })).rows[0].project, 'example')
})

test('desktop discovery and optional symlink traversal', async (t) => {
  const old = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = home
  t.after(() => {
    if (old === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = old
  })
  const src = path.join(
    home,
    'Claude-3p',
    'local-agent-mode-sessions',
    'a',
    'b',
    'c',
    '.claude',
    'projects',
  )
  fs.mkdirSync(src, { recursive: true })
  fs.copyFileSync(path.resolve(__dirname, '../sample.jsonl'), path.join(src, 'file.jsonl'))
  assert.equal((await audit('--desktop', { all: true })).rows[0].calls, 5)
  const link = path.join(home, 'link')
  try {
    fs.symlinkSync(src, link, 'junction')
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('No link permission')
    throw e
  }
  await assert.rejects(audit(link, { all: true }), /links/)
  assert.equal((await audit(link, { all: true, follow: true })).rows[0].calls, 5)
})

test('handwritten limits survive price-only edits and missing limits stop admissions', () => {
  const hook = require('../src/hook.cjs')
  const file = path.join(home, 'limits.json')
  const run = (i) =>
    hook(
      JSON.stringify({ session_id: 'manual', tool_use_id: String(i), tool_name: 'Agent' }),
      10,
      true,
    )
  fs.writeFileSync(file, JSON.stringify({ globalDailyCalls: 1 }))
  assert.equal(run(1), undefined)
  assert.match(run(2), /LIMIT_REACHED/)
  fs.writeFileSync(file, JSON.stringify({ globalDailyCalls: 2, prices: { example: [1, 2, 3, 4] } }))
  assert.equal(run(3), undefined)
  fs.unlinkSync(file)
  assert.match(run(4), /LIMITS_MISSING/)
  fs.writeFileSync(file, '{}')
  assert.equal(run(5), undefined)
})
test('import preview and apply use the same validated editor', () => {
  const { importRules } = require('../src/limits-editor.cjs')
  const file = path.join(home, 'candidate.json')
  fs.writeFileSync(file, '{"globalDailyCalls":8}')
  assert.equal(importRules(file, false).to.globalDailyCalls, 8)
  assert.equal(require('../src/budget.cjs').load().globalDailyCalls, undefined)
  assert.equal(importRules(file, true).values.globalDailyCalls, 8)
})
