const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const checked = new Set()
function check(file, ancestry = []) {
  assert(!ancestry.includes(file), 'Module cycle: ' + [...ancestry, file].join(' -> '))
  if (checked.has(file)) return
  const source = fs.readFileSync(file, 'utf8')
  if(file.endsWith('.json')){JSON.parse(source);checked.add(file);return}
  new vm.Script(source, {filename:file})
  for (const [,name] of source.matchAll(/require\(['"](\.\.?\/[^'"]+)['"]\)/g))
    check(path.resolve(path.dirname(file),name),[...ancestry,file])
  checked.add(file)
}
check(path.join(root,'cli.cjs'))
for (const name of fs.readdirSync(path.join(root,'src')))
  if (name.endsWith('.cjs')) check(path.join(root,'src',name))
console.log('Checked',checked.size,'modules')
