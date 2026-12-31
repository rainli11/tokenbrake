const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brake-hot-'))
process.env.BRAKE_HOME = dir
const db = require('../src/db.cjs'),
  history = require('../src/history.cjs'),
  budget = require('../src/budget.cjs')
try {
  const file = path.join(dir, 'large.jsonl'),
    time = Date.now()
  const row =
    JSON.stringify({
      type: 'assistant',
      timestamp: new Date(time).toISOString(),
      message: { id: 'x', usage: { input_tokens: 10 }, content: 'a'.repeat(800) },
    }) + '\n'
  for (let i = 0; i < 40; i++) fs.appendFileSync(file, row.repeat(1000))
  fs.writeFileSync(budget.file, '{"dailyObservedTokens":1000}')
  db.write((c) =>
    c.exec(
      'WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<100000) INSERT INTO events SELECT ' +
        time +
        ",'s',n,'p','Task','DENY','test',1,'p',0 FROM rows",
    ),
  )
  const start = performance.now()
  db.open((c) => budget.sync(c, file, budget.load(), time, { full: true }))
  console.log({ bootstrapMs: performance.now() - start })
  const times = []
  for (let i = 0; i <= 40; i++) {
    const begin = performance.now()
    assert.equal(
      history.record(
        { tool_name: 'Task', session_id: 'new', tool_use_id: String(i), transcript_path: file },
        99,
      ),
      undefined,
    )
    times.push(performance.now() - begin)
  }
  const cold = times.shift()
  times.sort((a, b) => a - b)
  db.open((c) => assert.equal(budget.observe(c, file, Date.now(), {}).bytes, 0))
  assert.ok(times[37] < 1000, 'Warm P95 exceeded 1 second')
  console.log({ events: 100000, bytes: fs.statSync(file).size, coldMs: cold, warmP95Ms: times[37] })
} finally {
  fs.rmSync(dir, { recursive: true })
}
