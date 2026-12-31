const fs = require('node:fs'),
  path = require('node:path')
function redact({ rows, limit, failed, historyUnavailable }) {
  const safe = rows.map(({ calls, over, admitted, denied, unmatched, delegationRepeats }) => ({
    calls,
    over,
    admitted,
    denied,
    unmatched,
    delegationRepeats,
  }))
  safe.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return {
    shared: true,
    historyUnavailable: !!historyUnavailable,
    limit,
    failed,
    rows: safe.map((r, i) => ({
      ...r,
      id: 'row-' + (i + 1),
      patterns: [],
      project: 'hidden',
      last: null,
    })),
  }
}
function sharedReport(data) {
  const columns = ['id', 'calls', 'over', 'admitted', 'denied', 'unmatched', 'delegationRepeats']
  if (data.historyUnavailable) columns.splice(3, 3)
  const cells = [columns, ...data.rows.map((r) => columns.map((c) => r[c]))]
  const csv = cells.map((row) => row.join(',')).join('\r\n')
  const table = cells
    .map((row, i) => {
      const tag = i ? 'td' : 'th'
      return '<tr>' + row.map((v) => '<' + tag + '>' + v + '</' + tag + '>').join('') + '</tr>'
    })
    .join('')
  return (
    '<!doctype html><meta charset="utf-8"><title>TokenBrake | Shared audit</title>' +
    '<style>body{font:16px system-ui;margin:5%;color:#123}table{border-collapse:collapse}td,th{padding:.7em;border-bottom:1px solid #abc;text-align:right}th{background:#def}</style>' +
    '<h1>Delegation counts</h1><p>Simulated cap ' +
    data.limit +
    ' per session. Failed scans: ' +
    data.failed +
    (data.historyUnavailable ? '. Hook history unavailable. Matching omitted.</p>' : '.</p>') +
    '<a download="delegations.csv" href="data:text/csv;charset=utf-8,' +
    encodeURIComponent(csv) +
    '">Download CSV</a><table>' +
    table +
    '</table>'
  )
}
function render(data) {
  if (data.shared) return sharedReport(data)
  const payload = JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
  return fs
    .readFileSync(path.join(__dirname, '../templates/view.html'), 'utf8')
    .replace('DATA_HERE', () => payload)
}
function report(data) {
  const { home, mkdir } = require('./state.cjs')
  const folder = path.join(home, 'reports')
  mkdir(folder)
  const file = path.join(
    folder,
    'tokenbrake-' + Date.now() + '-' + require('node:crypto').randomUUID() + '.html',
  )
  fs.writeFileSync(file, render(data), { mode: 0o600, flag: 'wx' })
  return file
}
module.exports = { redact, render, report }
