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
      'Usage is still catching up. Retry or run bootstrap <file.jsonl>.',
    ],
    [
      'model missing price',
      'PRICE_MISSING',
      'Check prices, run doctor --repair after price changes, then bootstrap <file.jsonl> --rescan.',
    ],
    [
      'request ID reused',
      'REQUEST_CONFLICT',
      'Request ID already admitted with different input. Check the client request.',
    ],
    ['policy changed', 'POLICY_CHANGED', 'Stop hooks and run doctor --repair.'],
    [
      'transcript unavailable',
      'METERING_UNAVAILABLE',
      'Check transcript_path and read access. Run doctor --metering.',
    ],
    ['metering busy', 'METERING_BUSY', 'Transcript changed concurrently. Retry.'],
    ['BUSY', 'LEDGER_BUSY', 'Ledger busy. Retry after maintenance.'],
    ['LEDGER_MISSING', 'LEDGER_MISSING', 'Initialized ledger is missing. Ask the user to restore it from backup.'],
    ['LIMITS_MISSING', 'LIMITS_MISSING', 'Previously saved limits are missing. Ask the user to restore limits.json.'],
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
