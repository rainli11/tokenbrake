const limits = new Set([
  'session',
  'globalDailyCalls',
  'projectDailyCalls',
  'burst',
  'dailyObservedTokens',
  'dailyEstimatedUSD',
])
function classify(reason) {
  if (!reason || reason === 'ok') return { code: 'OK' }
  if (limits.has(reason))
    return {
      code: 'LIMIT_REACHED',
      message:
        'Delegation limit reached (' +
        reason +
        '). Continue without delegation or ask the user for help.',
    }
  const faults = [
    [
      'metering backlog',
      'METERING_BACKLOG',
      'Pause delegation and run bootstrap <file.jsonl>. Do not loop retries.',
    ],
    [
      'model missing price',
      'PRICE_MISSING',
      'Add the missing rate or correct the model ID and rescan the transcript.',
    ],
    [
      'request ID reused',
      'REQUEST_CONFLICT',
      'Request ID already admitted with different input. Check the client request.',
    ],
    [
      'missing price model ID',
      'PRICE_MISSING',
      'Missing model ID. Check the transcript and rescan.',
    ],
    ['policy changed', 'POLICY_CHANGED', 'Stop hooks and run doctor --repair.'],
    [
      'transcript unavailable',
      'METERING_UNAVAILABLE',
      'Check transcript_path and read access. Run doctor --metering.',
    ],
    ['metering busy', 'METERING_BUSY', 'Transcript changed concurrently. Retry.'],
    ['BUSY', 'LEDGER_BUSY', 'Ledger busy. Retry after maintenance.'],
    [
      'LEDGER_MISSING',
      'LEDGER_MISSING',
      'Initialized ledger is missing. Ask the user to restore it from backup.',
    ],
    [
      'LIMITS_MISSING',
      'LIMITS_MISSING',
      'Previously saved limits are missing. Ask the user to restore limits.json.',
    ],
    ['ACCESS', 'STATE_ACCESS', 'Check local directory permissions. Run doctor.'],
    ['RUNTIME', 'NODE_RUNTIME', 'Use Node 24 with SQLite support.'],
    ['SCHEMA', 'LEDGER_SCHEMA', 'Unsupported ledger version. Check the installed version.'],
    ['DISK_FULL', 'DISK_FULL', 'Free disk space before retrying.'],
    ['INVALID_LIMITS', 'INVALID_LIMITS', 'Check limits.json with doctor.'],
    ['SQLITE_ERROR', 'LEDGER_ERROR', 'Check SQLite integrity with doctor.'],
    ['HOOK_TYPE', 'HOOK_TYPE', 'Unexpected hook data or implementation error. Run doctor --probe.'],
    ['VERIFY', 'VERIFY_FAILED', 'TokenBrake could not verify delegation. Run doctor.'],
  ]
  const [, code, message] = faults.find(([prefix]) => reason.startsWith(prefix)) || [
    '',
    'METERING_GAP',
    'Run doctor --metering, correct the affected source and run bootstrap <file.jsonl> --rescan.',
  ]
  return {
    code,
    message:
      code === 'METERING_BACKLOG'
        ? message + ' ' + (reason.match(/\d+ bytes remaining/)?.[0] || '')
        : message,
  }
}
function explain(reason) {
  const { code, message } = classify(reason)
  return '[' + code + '] ' + message
}
module.exports = { classify, explain }
