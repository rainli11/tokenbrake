const fs = require('node:fs'),
  path = require('node:path')
const { cap, sessionKey } = require('./policy.cjs')
const { home, mkdir } = require('./state.cjs')
const { matcher } = require('./policy.cjs')
const cli = path.resolve(__dirname, '../cli.cjs')
function config(limit) {
  const paths = [process.execPath, cli].map((p) => p.replaceAll('\\', '/'))
  if (paths.some((p) => /["$%!`\r\n]/.test(p))) throw Error('Use a simple installation path')
  const command =
    '"' +
    paths[0] +
    '" --disable-warning=ExperimentalWarning "' +
    paths[1] +
    '" hook ' +
    cap(limit) +
    ' --tokenbrake-v2 || exit 2'
  return { matcher, hooks: [{ type: 'command', statusMessage: 'TokenBrake', command }] }
}
const samples = ['PostToolUse', 'Stop', 'SubagentStop']
function handlers(limit) {
  const pre = config(limit)
  const command = pre.hooks[0].command.split('" hook ')[0] + '" meter --tokenbrake-v2'
  const hooks = { PreToolUse: [pre] }
  for (const name of samples) {
    const entry = {
      hooks: [
        {
          type: 'command',
          statusMessage: 'TokenBrake',
          command,
          ...(name === 'Stop' ? { async: true } : {}),
        },
      ],
    }
    if (name === 'PostToolUse') entry.matcher = matcher
    hooks[name] = [entry]
  }
  return hooks
}
function locate(project) {
  let dir = path.resolve(project || '.')
  if (!project) {
    while (!fs.existsSync(path.join(dir, '.git'))) {
      if (dir === path.dirname(dir)) throw Error('No Git root. Specify --project <folder>')
      dir = path.dirname(dir)
    }
  }
  if (!fs.statSync(dir).isDirectory()) throw Error('Invalid project directory')
  const file = path.join(fs.realpathSync(dir), '.claude', 'settings.local.json')
  for (const p of [path.dirname(file), file]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('Refusing to edit linked settings')
  }
  return file
}
function parse(raw, file) {
  let obj
  try {
    obj = JSON.parse((raw ?? '{}').replace(/^\uFEFF/, ''))
  } catch {
    throw Error(file + ': invalid JSON. Comments are unsupported. No changes made.')
  }
  const valid = (x) => x && typeof x === 'object' && !Array.isArray(x)
  if (
    !valid(obj) ||
    ('hooks' in obj && !valid(obj.hooks)) ||
    (obj.hooks && 'PreToolUse' in obj.hooks && !Array.isArray(obj.hooks.PreToolUse))
  )
    throw Error(file + ': invalid hooks structure')
  return obj
}
// statusMessage is a supported Claude Code hook field. Legacy commands still
// need the exact TokenBrake argument and script layout to qualify.
function belongs(h, mode) {
  if (h?.type !== 'command' || typeof h.command !== 'string') return false
  const command = h.command.replaceAll('\\', '/')
  const match =
    /^(node|"[^"]+")( --disable-warning=ExperimentalWarning)? "[^"]+\/cli\.cjs" (hook [1-9]\d?|meter) --tokenbrake-v[12](?: \|\| exit 2)?$/.exec(
      command,
    )
  if (!match || !match[3].startsWith(mode)) return false
  if (h.statusMessage != null) return h.statusMessage === 'TokenBrake'
  return !match[2] && /^(node|"[^"]*\/node(?:\.exe)?")$/.test(match[1])
}
const owned = (h) => belongs(h, 'hook')
function plan(raw, file, action, limit) {
  const settings = parse(raw, file),
    next = [],
    removed = []
  if (action === 'install' && settings.disableAllHooks)
    throw Error(file + ': disableAllHooks is enabled. Review this setting before installation.')
  settings.hooks ??= {}
  for (const name of samples) {
    const entries = settings.hooks[name] ?? []
    if (!Array.isArray(entries)) throw Error(file + ': invalid ' + name)
    const kept = []
    for (const e of entries) {
      if (!Array.isArray(e?.hooks)) {
        kept.push(e)
        continue
      }
      const hooks = e.hooks.filter((h) => !belongs(h, 'meter'))
      if (hooks.length === e.hooks.length) kept.push(e)
      else {
        removed.push(e)
        if (hooks.length) kept.push({ ...e, hooks })
      }
    }
    if (action === 'install') kept.push(...handlers(limit)[name])
    if (kept.length) settings.hooks[name] = kept
    else delete settings.hooks[name]
  }
  for (const entry of settings.hooks.PreToolUse || []) {
    if (entry?.matcher !== matcher || !Array.isArray(entry?.hooks)) {
      next.push(entry)
      continue
    }
    const keep = entry.hooks.filter((h) => !owned(h))
    if (keep.length === entry.hooks.length) {
      next.push(entry)
      continue
    }
    removed.push(...entry.hooks.filter(owned))
    if (keep.length) next.push({ ...entry, hooks: keep })
  }
  if (action === 'install') next.push(config(limit))
  else if (!removed.length) return raw
  if (next.length) settings.hooks.PreToolUse = next
  else delete settings.hooks.PreToolUse
  if (!Object.keys(settings.hooks).length) delete settings.hooks
  return JSON.stringify(settings, null, 2) + '\n'
}
function summary(raw, file) {
  const obj = parse(raw, file)
  const caps = (obj.hooks?.PreToolUse || []).flatMap((e) =>
    e?.matcher === matcher && Array.isArray(e.hooks)
      ? e.hooks.filter(owned).map((h) => h.command.match(/ hook (\d+) /)[1])
      : [],
  )
  const active = samples.filter(
    (name) =>
      Array.isArray(obj.hooks?.[name]) &&
      obj.hooks[name].some(
        (e) => Array.isArray(e?.hooks) && e.hooks.some((h) => belongs(h, 'meter')),
      ),
  )
  return 'cap: ' + (caps.join(', ') || 'none') + ' | samplers: ' + (active.join(', ') || 'none')
}
function edit(action, limit, project, dry, selection, log = console.log, expected) {
  const file = locate(project),
    read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
  const raw = read(),
    folder = path.join(home, 'backups', sessionKey(file))
  if (expected && (expected.file !== file || expected.raw !== raw))
    throw Error('配置已改变，请重新预览。')
  const ids = fs.existsSync(folder)
    ? fs
        .readdirSync(folder)
        .filter((n) => /^\d+-[a-f0-9-]+\.bak$/.test(n))
        .sort()
    : []
  const load = (id) => fs.readFileSync(path.join(folder, id), 'utf8')
  if (action === 'backups') {
    for (const id of ids) log(id, summary(load(id), file), id === ids[0] ? 'earliest' : '')
    return
  }
  let output
  if (action === 'restore') {
    const id = selection === 'original' ? ids[0] : selection
    if (!id || !ids.includes(id))
      throw Error('Choose restore --original or --id <filename> from backups')
    const previous = parse(load(id), file)
    // Restore only the managed handler. Preserve later changes to other settings.
    const handler = (previous.hooks?.PreToolUse || [])
      .find((e) => e?.matcher === matcher && e.hooks?.some(owned))
      ?.hooks.find(owned)
    output = handler
      ? plan(raw, file, 'install', handler.command.match(/ hook (\d+) /)[1])
      : plan(raw, file, 'uninstall')
    log('Selected', id)
  } else output = plan(raw, file, action, limit)
  if (action === 'install')
    log('Node', process.versions.node, '| Runtime', process.execPath, '| CLI', cli, '| State', home)
  if (output === raw) return log('No changes:', file)
  log(file, '\n- ' + summary(raw, file) + '\n+ ' + summary(output, file))
  log(
    'Full settings will be backed up. They may contain credentials. Check the state directory permissions.',
  )
  if (dry) return
  mkdir(path.dirname(file))
  mkdir(folder)
  const tmp = file + '.' + require('node:crypto').randomUUID()
  fs.writeFileSync(tmp, output, { flag: 'wx', mode: 0o600 })
  try {
    const stamp = Math.max(Date.now(), Number(ids.at(-1)?.split('-')[0] || 0) + 1)
    const backup = path.join(folder, stamp + '-' + require('node:crypto').randomUUID() + '.bak')
    fs.writeFileSync(backup, raw ?? '{}', { flag: 'wx', mode: 0o600 })
    log('Backup:', backup)
    if (locate(project) !== file || read() !== raw) throw Error('Settings changed. Retry.')
    fs.renameSync(tmp, file)
    require('./limits-journal.cjs').replace(
      path.join(folder, 'handler.json'),
      JSON.stringify({
        since: Math.floor(fs.statSync(file).mtimeMs),
        digest: sessionKey(summary(output, file)),
      }),
    )
  } finally {
    fs.rmSync(tmp, { force: true })
  }
  log('Restart Claude Code and check /hooks.')
}
function installedSince(file, raw) {
  const marker = path.join(home, 'backups', sessionKey(file), 'handler.json')
  if (fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
    const { since, digest } = JSON.parse(fs.readFileSync(marker, 'utf8'))
    if (Number.isSafeInteger(since) && digest === sessionKey(summary(raw, file))) return since
  }
  return Math.floor(fs.statSync(file).mtimeMs)
}
module.exports = {
  installedSince,
  samples,
  handlers,
  config,
  locate,
  parse,
  owned,
  plan,
  edit,
  matcher,
}
