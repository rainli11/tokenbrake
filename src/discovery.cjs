const fs = require('node:fs'),
  path = require('node:path')
const projects = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(require('node:os').homedir(), '.claude'),
  'projects',
)
function desktop() {
  const roots = []
  if (!process.env.LOCALAPPDATA) return roots
  function visit(dir, depth) {
    try {
      const p = path.join(dir, '.claude', 'projects')
      if (
        fs.lstatSync(path.dirname(p), { throwIfNoEntry: false })?.isDirectory() &&
        fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory()
      )
        roots.push(p)
      if (!depth) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
        if (entry.isDirectory() && entry.name !== '.claude')
          visit(path.join(dir, entry.name), depth - 1)
    } catch (e) {
      console.error('Desktop discovery:', e.code)
    }
  }
  for (const name of ['Claude', 'Claude-3p']) {
    const dir = path.join(process.env.LOCALAPPDATA, name, 'local-agent-mode-sessions')
    try {
      if (fs.existsSync(dir)) visit(dir, 8)
    } catch (e) {
      console.error('Desktop discovery:', e.code)
    }
  }
  return roots
}
function* files(p, stats, follow, visited) {
  try {
    if (!follow && fs.lstatSync(p).isSymbolicLink()) {
      stats.links++
      console.error('Link skipped (use --follow-symlinks):', p)
      return
    }
    const real = fs.realpathSync(p)
    if (visited.has(real)) return
    visited.add(real)
    const stat = fs.statSync(real)
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(real))
        yield* files(path.join(real, name), stats, follow, visited)
    } else if (stat.isFile() && real.endsWith('.jsonl')) yield real
  } catch (e) {
    stats.failed++
    console.error('Discovery error', p, e.code)
  }
}
module.exports = { desktop, projects, files }
