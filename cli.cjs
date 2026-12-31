#!/usr/bin/env node
const [command, ...args] = process.argv.slice(2)
if (command === 'demo' || (command === 'ui' && args.includes('--demo'))) {
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(
    require('node:path').join(require('node:os').tmpdir(), 'tokenbrake-demo-'),
  )
  process.env.BRAKE_HOME = dir
  process.once('SIGINT', () => process.exit(0))
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
}
if (command === 'hook') {
  let reason
  try {
    const matched = args.includes('--tokenbrake-v1') || args.includes('--tokenbrake-v2')
    reason = require('./src/hook.cjs')(require('node:fs').readFileSync(0, 'utf8'), args[0], matched)
  } catch (error) {
    const category = ['MODULE_NOT_FOUND', 'ERR_UNKNOWN_BUILTIN_MODULE', 'EACCES', 'EPERM'].includes(
      error.code,
    )
      ? error.code
      : error instanceof SyntaxError
        ? 'SYNTAX'
        : 'LOAD'
    reason = '[HOOK_' + category + '] TokenBrake hook unavailable. Run doctor.'
  }
  if (reason)
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      }),
    )
} else {
  Promise.resolve()
    .then(() => require('./src/cli.cjs')(command, args))
    .catch((e) => {
      args.includes('--json')
        ? console.log(JSON.stringify({ error: e.message }))
        : console.error(e.message)
      process.exitCode = 1
    })
}
