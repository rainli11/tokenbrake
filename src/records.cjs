const fs = require('node:fs'),
  path = require('node:path')
const { sessionKey: key } = require('./policy.cjs')
const { home, mkdir } = require('./state.cjs')
const { lines } = require('./lines.cjs')
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  return (
    '{' +
    Object.keys(v)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
      .join(',') +
    '}'
  )
}
const crypto = require('node:crypto')
const fingerprintFile = path.join(home, 'fingerprint.key')
let secret
let unavailable = false
function rotateFingerprint() {
  mkdir(home)
  const old = fs.lstatSync(fingerprintFile, { throwIfNoEntry: false })
  if (old && !old.isFile()) throw Error('Refusing to replace non-regular fingerprint key')
  const temp = fingerprintFile + '.' + crypto.randomUUID()
  fs.writeFileSync(temp, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temp, fingerprintFile)
  } finally {
    fs.rmSync(temp, { force: true })
  }
  secret = undefined
  unavailable = false
}
function fingerprint(input) {
  if (unavailable) return null
  if (!secret) {
    try {
      mkdir(home)
      const file = fingerprintFile
      if (!fs.existsSync(file)) {
        try {
          fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 })
        } catch (e) {
          if (e.code !== 'EEXIST') throw e
        }
      }
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size !== 32) {
        unavailable = true
        console.error(
          'Duplicate analysis unavailable. Run fingerprint --rotate to regenerate the local key.',
        )
        return null
      }
      secret = fs.readFileSync(file)
      if (secret.length !== 32) {
        secret = undefined
        unavailable = true
        console.error('Fingerprint key changed while reading. Retry or run fingerprint --rotate.')
        return null
      }
    } catch (e) {
      if (!['EACCES', 'EROFS', 'EPERM'].includes(e.code)) throw e
      secret = crypto.randomBytes(32)
      console.error('Using ephemeral fingerprints: state directory is read-only')
    }
  }
  return crypto.createHmac('sha256', secret).update(input).digest('hex').slice(0, 16)
}
function normalize(r) {
  const m = r?.message
  if (r?.type !== 'assistant') return
  if (typeof r.sessionId !== 'string' || !r.sessionId) return null
  const id = key(r.sessionId),
    ts = Date.parse(r.timestamp),
    u = m?.usage
  const fields = [
    'input_tokens',
    'output_tokens',
    'cache_read_input_tokens',
    'cache_creation_input_tokens',
  ]
  const values = fields.map((k) => (Number.isSafeInteger(u?.[k]) && u[k] > 0 ? u[k] : 0))
  const tools = []
  for (const t of Array.isArray(m?.content) ? m.content : []) {
    if (t?.type !== 'tool_use' || typeof t.id !== 'string' || !t.id) continue
    const name = [
      ...require('./policy.cjs').tools,
      'Read',
      'Write',
      'Edit',
      'Bash',
      'Glob',
      'Grep',
      'WebFetch',
      'WebSearch',
    ].includes(t.name)
      ? t.name
      : 'Other'
    tools.push([
      key(t.id),
      name,
      t.input == null ? null : fingerprint(canonical([t.name, t.input])),
    ])
  }
  const msg = typeof m?.id === 'string' && m.id ? key(m.id) : null
  if (!msg && !tools.length) return null
  return [
    id,
    Number.isFinite(ts) ? ts : null,
    typeof r.cwd === 'string' ? key(r.cwd) : null,
    msg,
    values,
    tools,
    typeof m?.model === 'string' ? key(m.model) : null,
  ]
}
function validCache(row) {
  const hex = (v) => typeof v === 'string' && /^[a-f0-9]{16}$/.test(v)
  const [id, t, p, m, counts, tools, model] = row
  return (
    (model === null || hex(model)) &&
    hex(id) &&
    (t === null || (Number.isFinite(new Date(t).getTime()) && typeof t === 'number')) &&
    (p === null || hex(p)) &&
    (m === null || hex(m)) &&
    Array.isArray(counts) &&
    counts.length === 4 &&
    counts.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Array.isArray(tools) &&
    tools.every(
      ([k, name, h]) =>
        hex(k) &&
        typeof name === 'string' &&
        /^[A-Za-z]{1,20}$/.test(name) &&
        (h === null || hex(h)),
    )
  )
}
const schema = 'tokenbrake/5'
async function checkCache(dest, header) {
  const digest = require('node:crypto').createHash('sha256')
  let number = 0,
    done = false,
    counts
  for await (const line of lines(dest)) {
    if (line === null) throw Error('cache line exceeds limit')
    if (done) throw Error('trailing records')
    if (!number++) {
      if (line !== header) throw Error('stale')
      continue
    }
    if (line.startsWith('end:')) {
      if (line !== 'end:' + digest.digest('hex')) throw Error('checksum mismatch')
      if (!counts) throw Error('missing counters')
      done = true
    } else if (line.startsWith('counts:')) {
      counts = JSON.parse(line.slice(7))
      if (
        !Array.isArray(counts) ||
        counts.length !== 2 ||
        !counts.every((n) => Number.isSafeInteger(n) && n >= 0)
      )
        throw Error('invalid counters')
      digest.update(line + '\n')
    } else {
      if (!validCache(JSON.parse(line))) throw Error('schema mismatch')
      digest.update(line + '\n')
    }
  }
  if (!done) throw Error('incomplete cache')
  return counts
}
async function* records(file, { cache, names }, stats) {
  const st = fs.statSync(file)
  const dest = path.join(home, 'cache-v3', key(file) + '.cache')
  const cacheKey = cache && !names ? fingerprint('schema') : null
  const header = schema + ':' + st.size + ':' + st.mtimeMs + ':' + (cacheKey || '')
  const enabled = Boolean(cacheKey)
  if (enabled && fs.existsSync(dest)) {
    let valid = false
    try {
      const [shapes, gaps] = await checkCache(dest, header)
      stats.assistantShapes += shapes
      stats.shapeGaps += gaps
      valid = true
    } catch (e) {
      if (e.message !== 'stale') console.error('Rebuilding corrupt cache for', file)
    }
    if (valid) {
      stats.cached++
      for await (const line of lines(dest)) {
        if (line !== header && !line.startsWith('end:') && !line.startsWith('counts:')) {
          yield JSON.parse(line)
        }
      }
      return
    }
  }
  const priorShapes = stats.assistantShapes || 0,
    priorGaps = stats.shapeGaps || 0
  let tmp,
    fd,
    number = 0,
    bad = false,
    buffer = header + '\n'
  const digest = require('node:crypto').createHash('sha256')
  try {
    if (enabled) {
      mkdir(path.dirname(dest))
      tmp = dest + '.' + require('node:crypto').randomUUID()
      fd = fs.openSync(tmp, 'wx', 0o600)
    }
    for await (const line of lines(file)) {
      number++
      if (line === null) {
        bad = true
        stats.skipped++
        stats.oversized = (stats.oversized || 0) + 1
        if (stats.oversized <= 20)
          console.error('Skipped line exceeding 8 MiB', file + ':' + number)
        continue
      }
      if (!line.trim()) continue
      let r, a
      try {
        r = JSON.parse(line)
      } catch {
        r = null
      }
      if (r?.type === 'assistant' || r?.message?.role === 'assistant' || r?.role === 'assistant') {
        stats.assistantShapes = (stats.assistantShapes || 0) + 1
        const usage = r.message?.usage
        if (
          r.type !== 'assistant' ||
          typeof r.sessionId !== 'string' ||
          !r.sessionId ||
          typeof r.message?.id !== 'string' ||
          !r.message.id ||
          !Number.isFinite(Date.parse(r.timestamp)) ||
          ![
            'input_tokens',
            'output_tokens',
            'cache_read_input_tokens',
            'cache_creation_input_tokens',
          ].some((k) => Number.isSafeInteger(usage?.[k]) && usage[k] >= 0)
        ) {
          stats.shapeGaps = (stats.shapeGaps || 0) + 1
        }
      }
      try {
        a = r ? normalize(r) : null
      } catch (e) {
        if (!(e instanceof RangeError)) throw e
        a = null
      }
      if (a === undefined) continue
      if (!a) {
        bad = true
        if (++stats.skipped <= 20) console.error('Skipped invalid record', file + ':' + number)
        continue
      }
      if (enabled) {
        const encoded = JSON.stringify(a) + '\n'
        digest.update(encoded)
        buffer += encoded
        if (buffer.length > 65536) {
          fs.writeSync(fd, buffer)
          buffer = ''
        }
      }
      if (names && a[2]) a[2] = r.cwd.split(/[\\/]/).filter(Boolean).pop()?.slice(0, 60) || '—'
      yield a
    }
    if (enabled && !bad) {
      const counts =
        'counts:' +
        JSON.stringify([stats.assistantShapes - priorShapes, stats.shapeGaps - priorGaps]) +
        '\n'
      digest.update(counts)
      fs.writeSync(fd, buffer + counts + 'end:' + digest.digest('hex') + '\n')
      fs.closeSync(fd)
      fd = undefined
      fs.renameSync(tmp, dest)
      tmp = undefined
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    if (tmp) fs.rmSync(tmp, { force: true })
  }
}
function useTemporaryKey() {
  secret = crypto.randomBytes(32)
}
module.exports = {
  useTemporaryKey,
  normalize,
  records,
  canonical,
  rotateFingerprint,
  fingerprintUnavailable: () => unavailable,
}
