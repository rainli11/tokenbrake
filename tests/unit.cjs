const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const sandbox=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'unit-state-'))
process.env.BRAKE_HOME=sandbox
test.after(()=>fs.rmSync(sandbox,{recursive:true}))
const hook=require('../src/hook.cjs')
const {audit}=require('../src/audit.cjs')
const {plan}=require('../src/settings.cjs')
const {cap,decide}=require('../src/policy.cjs')
const temp=t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'brake-unit-'))
  t.after(()=>fs.rmSync(dir,{recursive:true}))
  return dir
}
test('tool filtering precedes cap validation',()=>{
  assert.equal(hook('{"tool_name":"Read"}','abc'),undefined)
  assert.match(hook('{"tool_name":"Agent","session_id":"a","tool_use_id":"1"}','abc'),/verify/)
  assert.equal(hook('bad',1),undefined)
  assert.match(hook('bad',1,undefined,true),/verify/)
})
test('caps and extras',()=>{
  for(const n of [0,-1,'',100,'a'])assert.throws(()=>cap(n))
  assert.deepEqual(decide(5,2,1),{limit:3,over:2})
})
test('bounded denials and unknown state version',t=>{
  const dir=temp(t)
  const call=i=>hook(JSON.stringify({tool_name:'Task',session_id:'s',tool_use_id:String(i)}),1,dir)
  assert.equal(call(0),undefined)
  for(let i=1;i<=300;i++)assert.match(call(i),/limit reached/)
  const session=path.join(dir,fs.readdirSync(dir)[0])
  assert.ok(fs.readdirSync(session).length<=258)
  fs.writeFileSync(path.join(session,'version'),'99')
  assert.match(call(0),/verify/)
})
test('invalid settings fail without replacement',()=>{
  for(const raw of ['{','null','{"hooks":{"PreToolUse":false}}'])assert.throws(()=>plan(raw,'settings.local.json','install',1),/settings.local.json/)
})
test('migration and removal preserve unrelated hooks',()=>{
  const data=plan(null,'f','install',1).replace('v2','v1')
  assert.equal(JSON.parse(plan(data,'f','install',2)).hooks.PreToolUse.length,1)
  assert.deepEqual(JSON.parse(plan(data,'f','uninstall')),{})
})
test('undated sample and date window',async()=>{
  const file=path.join(__dirname,'../sample.jsonl')
  await assert.rejects(audit(file),/undated/)
  const r=await audit(file,{all:true})
  assert.equal(r.rows[0].calls,5)
  assert.equal(r.rows[0].over,3)
})
test('cross-file duplicates, rolling window, nested repeats and privacy',async t=>{
  const dir=temp(t)
  const row=JSON.parse(fs.readFileSync(path.join(__dirname,'../example.jsonl'),'utf8').split('\n')[0])
  row.timestamp=new Date().toISOString()
  row.cwd='/PRIVATE'
  const first=JSON.stringify(row)
  row.message.usage.output_tokens=777
  row.message.content[0].id='another'
  fs.writeFileSync(path.join(dir,'a.jsonl'),first+'\n'+first)
  fs.writeFileSync(path.join(dir,'b.jsonl'),JSON.stringify(row))
  row.timestamp='2000-01-01T00:00:00Z'
  row.message.id='old'
  fs.writeFileSync(path.join(dir,'old.jsonl'),JSON.stringify(row))
  const r=await audit(dir)
  assert.equal(r.rows[0].output,777)
  assert.equal(r.rows[0].messages,1)
  assert.equal(r.rows[0].delegationRepeats,1)
  assert.ok(!JSON.stringify(r).includes('PRIVATE'))
})
test('unreadable file does not discard other sessions',async t=>{
  const dir=temp(t)
  for(const n of ['a','b'])fs.copyFileSync(path.join(__dirname,'../sample.jsonl'),path.join(dir,n+'.jsonl'))
  const original=fs.createReadStream
  t.mock.method(fs,'createReadStream',file=>original(file.endsWith('a.jsonl')?file+'.gone':file))
  const r=await audit(dir,{all:true})
  assert.equal(r.failed,1)
  assert.equal(r.rows[0].calls,5)
})
test('report escapes script termination and replacement syntax',()=>{
  const html=require('../src/report.cjs').render({project:'</script><img src=x>$&'})
  assert.ok(!html.includes('</script><img'))
  assert.ok(!html.includes('DATA_HERE'))
})
