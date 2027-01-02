const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const settings = require('./settings.cjs')
const { cap } = require('./policy.cjs')
const { Worker } = require('node:worker_threads')
const store = require('./db.cjs')
const budget = require('./budget.cjs')
const token = () => randomBytes(32).toString('hex')
const template = () =>
  fs
    .readFileSync(path.join(__dirname, '../templates/console.html'), 'utf8')
    .replace('/*VALIDATE_INPUT*/', () => require('./validate-input.cjs').toString())
function model(project, demo) {
  // Bind the server to one resolved project for its entire lifetime.
  const file = settings.locate(project)
  const root = path.dirname(path.dirname(file))
  let pending
  function inspect() {
    if (settings.locate(root) !== file) throw Error('项目路径已改变，请重启管理台。')
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    const config = settings.parse(raw, file)
    const handlers = (config.hooks?.PreToolUse || []).flatMap((e) =>
      Array.isArray(e?.hooks) ? e.hooks.filter(settings.owned) : [],
    )
    const limit = handlers.length ? Number(handlers[0].command.match(/ hook (\d+) /)[1]) : null
    return {
      raw,
      info: {
        project: demo ? '演示项目' : root,
        demo,
        limit,
        disabled: !!config.disableAllHooks,
        duplicate: handlers.length > 1,
      },
    }
  }
  function preview(action, value) {
    pending = null
    if (!['install', 'uninstall'].includes(action)) throw Error('未知操作')
    const { raw, info } = inspect()
    if (action === 'install' && !Number.isInteger(value)) throw Error('请输入 1 至 99 的整数。')
    const limit = action === 'install' ? cap(value) : undefined
    if (action === 'install') {
      budget.load()
      store.preflight()
    }
    const next = settings.plan(raw, file, action, limit)
    if (raw === next) throw Error('当前已是目标配置，无需修改。')
    const id = token()
    pending = { id, raw, file, limit, action, until: Date.now() + 120000 }
    return {
      id,
      action,
      from: info.limit,
      to: limit ?? null,
      file: demo ? '临时项目/.claude/settings.local.json' : file,
    }
  }
  function apply(id) {
    const p = pending
    pending = null
    if (!p || id !== p.id || Date.now() > p.until) throw Error('预览已失效，请重新预览。')
    if (inspect().raw !== p.raw) throw Error('配置已改变，请重新预览。')
    if (p.action === 'install') {
      budget.load()
      store.preflight()
      store.open(() => {})
    }
    settings.edit(p.action, p.limit, root, false, null, () => {}, p)
    return inspect().info
  }
  return { state: () => inspect().info, preview, apply }
}
async function start({ demo, overview = false, project, logs, desktop = false }) {
  if (demo) {
    project = path.join(require('./state.cjs').home, 'demo-project')
    fs.mkdirSync(project, { recursive: true })
  }
  const manager = overview
    ? { state: () => ({ overview: true, limit: null }) }
    : model(project, !!demo)

  if (demo && !fs.existsSync(budget.file))
    fs.writeFileSync(
      budget.file,
      JSON.stringify({ prices: { 'demo-model': [3, 15, 0.3, 3.75] } }),
      { flag: 'wx', mode: 0o600 },
    )
  const discovery = require('./discovery.cjs')
  const useDesktop =
    !demo &&
    !logs &&
    (desktop || (!fs.existsSync(discovery.projects) && discovery.desktop().length > 0))
  const source = demo ? '--demo' : logs ? path.resolve(logs) : useDesktop ? '--desktop' : undefined
  const sourceLabel = demo ? 'Demo' : logs ? 'JSONL' : useDesktop ? 'Claude Desktop' : 'Claude Code'
  const limits = overview
    ? null
    : require('./limits-editor.cjs').editor(
        fs.realpathSync(project),
        demo
          ? null
          : () => (logs ? [source] : useDesktop ? discovery.desktop() : [discovery.projects]),
      )
  const key = token()
  let origin,
    scanning = false,
    timer
  function renew() {
    clearTimeout(timer)
    timer = setTimeout(() => server.close(), 30 * 60 * 1000)
    timer.unref()
  }
  const server = http.createServer(async (req, res) => {
    const send = (status, data, html = false) => {
      res.writeHead(status, {
        'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      })
      res.end(html ? data : JSON.stringify(data))
    }
    try {
      if ('http://' + req.headers.host !== origin) return send(403, {})
      if (req.method === 'GET' && req.url === '/') return send(200, template(), true)
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers.authorization !== 'Bearer ' + key ||
        req.headers['content-type'] !== 'application/json'
      )
        return send(403, {})
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        chunks.push(chunk)
        size += chunk.length
        if (size > 65536) return send(413, { error: '请求超过 64 KiB。' })
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      renew()
      if (req.url === '/activity') return send(200, {})
      if (overview && !['/state', '/audit', '/audit/status', '/audit/cancel'].includes(req.url))
        return send(403, { error: 'Overview is read-only' })
      switch (req.url) {
        case '/limits':
          return send(200, limits.state())
        case '/limits/preview':
          return send(200, limits.preview(data))
        case '/limits/apply':
          return send(200, limits.apply(data.id))
        case '/state':
          return send(200, { ...manager.state(), sourceLabel })
        case '/preview':
          return send(200, manager.preview(data.action, data.limit))
        case '/apply':
          return send(200, { ...manager.apply(data.id), sourceLabel })
        case '/audit/status':
          return send(200, { logs: scanning ? Atomics.load(scanning, 1) : 0 })
        case '/audit/cancel':
          if (scanning) Atomics.store(scanning, 0, 1)
          return send(200, { cancelled: !!scanning })
        case '/audit': {
          if (scanning) return send(409, { error: '扫描进行中' })
          if (![7, 14, 30, 90].includes(data.days)) throw Error('无效时间范围')
          const signal = new SharedArrayBuffer(8)
          scanning = new Int32Array(signal)
          try {
            const options = {
              days: data.days,
              cache: !demo && !overview,
              overview,
              demoPrices: demo ? budget.load().prices || {} : undefined,
            }
            const result = await new Promise((resolve, reject) => {
              const worker = new Worker(path.join(__dirname, 'scan-worker.cjs'), {
                workerData: { source, options, signal },
              })
              worker.once('message', (m) => (m.error ? reject(Error(m.error)) : resolve(m.result)))
              worker.once('error', reject)
              worker.once('exit', () => reject(Error('Scan stopped')))
            })
            return send(200, result)
          } finally {
            scanning = false
          }
        }
        default:
          return send(404, {})
      }
    } catch (e) {
      send(400, { error: e.message })
    }
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  origin = 'http://127.0.0.1:' + server.address().port
  renew()
  server.on('close', () => clearTimeout(timer))
  return { server, url: origin + '/#' + key }
}
module.exports = { start, model, template }
