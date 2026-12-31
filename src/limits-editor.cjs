const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const budget = require('./budget.cjs')
const store = require('./db.cjs')
const { home, mkdir } = require('./state.cjs')
const { hash, sessionKey } = require('./policy.cjs')
const { projectKey } = require('./history.cjs')
const fields = ['globalDailyCalls', 'projectDailyCalls', 'dailyObservedTokens', 'dailyEstimatedUSD']
const backup = path.join(home, 'limits.previous.json')

function read(file) {
  for (const target of [home, file]) {
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('不支持链接配置文件或目录。')
  }
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  const limits = budget.validate(JSON.parse((raw ?? '{}').replace(/^\uFEFF/, '')))
  return { raw, limits, revision: hash(JSON.stringify(raw)) }
}
function replace(file, content) {
  const tmp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(tmp, file)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}
function editable(limits) {
  return {
    ...Object.fromEntries(fields.map((k) => [k, limits[k] ?? null])),
    prices: Object.entries(limits.prices || {}),
  }
}
function merge(old, input) {
  const next = { ...old }
  for (const k of fields) {
    if (input[k] === null) delete next[k]
    else next[k] = input[k]
  }
  if (!Array.isArray(input.prices)) throw Error('价格表格式错误。')
  const names = new Set()
  for (const [name, values] of input.prices) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim() !== name ||
      names.has(name) ||
      name.length > 256
    )
      throw Error('模型 ID 不能为空、重复或包含首尾空格。')
    if (
      !Array.isArray(values) ||
      values.length !== 4 ||
      !values.every((n) => Number.isFinite(n) && n >= 0)
    )
      throw Error('每个模型须填写四项非负单价。')
    names.add(name)
  }
  if (names.size) next.prices = Object.fromEntries(input.prices)
  else delete next.prices
  if (next.dailyEstimatedUSD && !names.size) throw Error('启用美元限额需要至少一个模型的单价。')
  return budget.validate(next)
}
function reprice(db, limits, day) {
  const rates = new Map(
    Object.entries(limits.prices || {}).map(([model, v]) => [sessionKey(model), v]),
  )
  const update = db.prepare('UPDATE usage SET usd=? WHERE day=? AND msg=?')
  let total = 0,
    tokens = 0,
    missing = 0
  const records = db.prepare(
    'SELECT u.*,m.model FROM usage u LEFT JOIN usage_models m USING(day,msg) WHERE u.day=?',
  )
  for (const row of records.iterate(day)) {
    const values = [row.a, row.b, row.c, row.d]
    const cost = budget.price(values, rates.get(row.model))
    if (cost === null) missing++
    if (cost !== null && !Number.isFinite(cost)) throw Error('费用超出范围，请检查价格。')
    tokens += values.reduce((a, b) => a + b, 0)
    total += cost ?? 0
    if (row.usd !== cost) update.run(cost ?? 0, day, row.msg)
  }
  const complete = !missing && tokens === budget.volume(db, day).tokens
  if (!complete && limits.dailyEstimatedUSD)
    throw Error(
      '今天存在缺少模型或价格的用量。请补齐价格或用 bootstrap <日志> --rescan 补账，再开启美元限额。',
    )
  if (complete) db.prepare("DELETE FROM issues WHERE day=? AND kind='model missing price'").run(day)
  db.prepare('UPDATE volume SET usd=? WHERE day=?').run(total, day)
}
function meteringReadiness(roots, limits) {
  const discovery = require('./discovery.cjs')
  const stats = { failed: 0, links: 0 }
  const result = { checked: 0, pending: 0, pendingBytes: 0, gaps: 0, truncated: false }
  const visited = new Set()
  const inspect = (db) => {
    const cursor = db?.prepare('SELECT offset,stamp FROM cursors WHERE source=?')
    const day = budget.clock(limits)(Date.now())
    result.gaps = db?.prepare("SELECT count(*) AS n FROM issues WHERE day=? AND (kind!='model missing price' OR ?=1)")
      .get(day, Number(Boolean(limits.dailyEstimatedUSD))).n || 0
    for (const root of roots) {
      if (!fs.existsSync(root)) continue
      for (const file of discovery.files(root, stats, false, visited)) {
        if (result.checked >= 100) {
          result.truncated = true
          return
        }
        result.checked++
        try {
          const st = fs.statSync(file)
          const previous = cursor?.get(budget.sourceKey(file))
          const stamp = [st.dev, st.ino, st.birthtimeMs].join(':')
          const offset = previous?.stamp === stamp && previous.offset <= st.size ? previous.offset : 0
          const pending = st.size - offset
          if (pending) {
            result.pending++
            result.pendingBytes += pending
          }
        } catch {
          stats.failed++
        }
      }
    }
  }
  if (fs.existsSync(store.file)) store.open(inspect, { readOnly: true })
  else inspect()
  return { ...result, failed: stats.failed, links: stats.links }
}

function editor(project, meteringRoots) {
  let pending
  function state() {
    const { limits, revision } = read(budget.file)
    const day = budget.clock(limits)(Date.now())
    let usage = null
    let usageStatus = 'missing'
    if (fs.existsSync(store.file)) {
      try {
        usage = store.open(
          (db) => {
            const volume = budget.volume(db, day)
            return {
              globalDailyCalls: store.counter(db, day, '*'),
              projectDailyCalls: store.counter(db, day, projectKey(project, limits.projectIds)),
              dailyObservedTokens:
                limits.dailyObservedTokens || limits.dailyEstimatedUSD ? volume.tokens : null,
              dailyEstimatedUSD: limits.dailyEstimatedUSD ? volume.usd : null,
              gaps: db.prepare('SELECT count(*) n FROM issues WHERE day=?').get(day).n,
            }
          },
          { readOnly: true },
        )
        usageStatus = 'available'
      } catch (e) {
        usageStatus = e.code === 'BUSY' ? 'busy' : 'unreadable'
      }
    }
    return {
      revision,
      values: editable(limits),
      canUndo: fs.existsSync(backup),
      timezone: limits.timezone || 'UTC',
      reset: limits.dailyReset || '00:00',
      usage,
      usageStatus,
    }
  }
  function preview(data) {
    pending = null
    const before = read(budget.file)
    if (data.revision !== before.revision) throw Error('配置已改变，请重新读取。')
    const previous = data.undo === true ? read(backup) : null
    if (previous && previous.raw === null) throw Error('没有可恢复的版本。')
    const next = merge(before.limits, previous ? editable(previous.limits) : data.values)
    if (JSON.stringify(editable(before.limits)) === JSON.stringify(editable(next)))
      throw Error('配置没有变化。')
    store.preflight()
    const enablesMetering =
      (!before.limits.dailyObservedTokens && next.dailyObservedTokens) ||
      (!before.limits.dailyEstimatedUSD && next.dailyEstimatedUSD)
    const metering = enablesMetering && meteringRoots ? meteringReadiness(meteringRoots(), next) : null
    const id = randomUUID()
    pending = { id, before, next, until: Date.now() + 120000 }
    return { id, from: editable(before.limits), to: editable(next), metering }
  }
  function apply(id) {
    const p = pending
    pending = null
    if (!p || p.id !== id || Date.now() > p.until) throw Error('预览已失效，请重新预览。')
    const { before, next } = p
    const content = JSON.stringify(next, null, 2) + '\n'
    const check = () => {
      if (read(budget.file).revision !== before.revision) throw Error('配置已改变，请重新读取。')
    }
    check()
    mkdir(home)
    let written = false
    try {
      store.write((db) => {
        check()
        budget.ensureBasis(db, before.limits)
        if (
          budget.basis(next) !== budget.basis(before.limits) ||
          (!before.limits.dailyEstimatedUSD && next.dailyEstimatedUSD)
        ) {
          reprice(db, next, budget.clock(next)(Date.now()))
          db.prepare("UPDATE meta SET v=? WHERE k='basis'").run(budget.basis(next))
        }
        read(backup)
        replace(backup, before.raw ?? '{}\n')
        check()
        replace(budget.file, content)
        written = true
      })
    } catch (e) {
      if (written && read(budget.file).raw === content) {
        if (before.raw === null) fs.unlinkSync(budget.file)
        else replace(budget.file, before.raw)
      }
      throw e
    }
    return state()
  }
  return { state, preview, apply }
}
module.exports = { editor }
