const fs = require('node:fs'),
  path = require('node:path')

const assert = require('node:assert/strict')
async function run() {
  const started = performance.now()
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'brake-perf-'))
  process.env.BRAKE_HOME = dir
  const { audit } = require('../src/audit.cjs')
  const file = path.join(dir, 'large.jsonl')
  try {
    let data = ''
    const timestamp = new Date().toISOString()
    for (let i = 1; i <= 1000000; i++) {
      data +=
        JSON.stringify({
          type: 'assistant',
          sessionId: 'single',
          timestamp,
          message: {
            id: 'm' + i,
            usage: { input_tokens: 1 },
            content: [{ type: 'tool_use', id: 't' + i, name: 'Agent', input: { job: i } }],
          },
        }) + '\n'
      if (i % 1000 === 0) {
        fs.appendFileSync(file, data)
        data = ''
      }
    }
    const { rows } = await audit(file)
    assert.equal(rows[0].calls, 1000000)
    assert.equal(rows[0].input, 1000000)
    assert.ok(performance.now() - started < 240000, 'Million-record audit exceeded four minutes')
    console.log(
      'PASS',
      rows[0].calls,
      'requests',
      fs.statSync(file).size,
      'bytes',
      process.resourceUsage().maxRSS,
      'KiB peak RSS',
    )
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
}
run()
