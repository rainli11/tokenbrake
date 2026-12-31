const fs = require('node:fs'),
  path = require('node:path')
const home = process.env.BRAKE_HOME || path.join(require('node:os').homedir(), '.tokenbrake')
if (!path.isAbsolute(home) || (process.platform === 'win32' && /^[\\/][^\\/]/.test(home)))
  throw Error('BRAKE_HOME must be an absolute path')
const root = path.join(home, 'sessions')
const extraFile = /^extra-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const slotFile = /^slot-[1-9]\d*$/
const bucket = /^deny-[a-f0-9]{2}$/
const legacy = /^blocked-[a-f0-9]{64}$/
const temp =
  /^(?:version|slot-[1-9]\d*|deny-[a-f0-9]{2})\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const valid = (k) => /^[0-9a-f]{16}$/.test(k)
function mkdir(d) {
  if (
    fs.lstatSync(home, { throwIfNoEntry: false })?.isSymbolicLink() ||
    fs.lstatSync(d, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw Error('Refusing linked state directory')
  fs.mkdirSync(d, { recursive: true, mode: 0o700 })
}
function verify(dir) {
  if (fs.lstatSync(dir).isSymbolicLink()) throw Error('Linked state directory')
  const version = path.join(dir, 'version')
  if (fs.existsSync(version) && fs.readFileSync(version, 'utf8') !== '2')
    throw Error('Unsupported state version')
}
function inspect(session, folder = root) {
  if (!valid(session)) throw Error('Invalid session')
  const dir = path.join(folder, session)
  verify(dir)
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
  const count = (re) => files.filter((n) => re.test(n)).length
  return {
    session,
    used: count(slotFile),
    extra: count(extraFile),
    legacyDenied: count(legacy),
    denialBuckets: count(bucket),
    pending: count(temp),
    updated: fs.statSync(dir).mtime.toISOString(),
  }
}
module.exports = { home, root, mkdir, inspect }
