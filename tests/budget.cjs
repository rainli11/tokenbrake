const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'brake-budget-'))
process.env.BRAKE_HOME=home
test.after(()=>fs.rmSync(home,{recursive:true}))
const budget=require('../src/budget.cjs'),{record,read}=require('../src/history.cjs')
const now=Date.now(),set=v=>fs.writeFileSync(budget.file,JSON.stringify(v))
const event=(session,cwd=home)=>({session_id:session,tool_use_id:'one',cwd,tool_name:'Task'})
test('invalid limits do not silently disable enforcement',()=>{
  for(const v of [{bad:1},{burst:{calls:1}},{projectDailyCalls:0}])assert.throws(()=>budget.validate(v))
  assert.throws(()=>budget.validate({dailyReset:['00:00']}))
  assert.doesNotThrow(()=>budget.validate({dailyReset:'00:00'}))
  assert.throws(()=>budget.validate({prices:{m:[0,0,0,0]},dailyEstimatedUSD:1,dailyReset:['00:00']}))
})
test('cross-session caps, retry, burst and day boundary',()=>{
  const t=Date.UTC(2025,0,1,23,59,0)
  set({projectDailyCalls:1,globalDailyCalls:2,burst:{calls:1,seconds:10}})
  assert.equal(record(event('a'),2,t),undefined)
  assert.equal(record(event('a'),2,t+1),undefined)
  assert.equal(record(event('b'),2,t+2),'projectDailyCalls')
  const other=path.join(home,'other')
  fs.mkdirSync(path.join(other,'.git'),{recursive:true})
  assert.equal(record(event('c',other),2,t+5),'burst')
  assert.equal(record(event('c',other),2,t+11000),undefined)
  assert.equal(record(event('b'),2,t+12000),'globalDailyCalls')
  assert.equal(record(event('b'),2,t+61000),undefined)
})
test('observed counters are deduplicated and block later requests across sessions',()=>{
  set({dailyObservedTokens:100})
  const src=path.join(home,'source.jsonl')
  const row=n=>JSON.stringify({type:'assistant',timestamp:new Date(now).toISOString(),message:{id:'m',usage:{output_tokens:n},content:'PRIVATE'}})
  fs.writeFileSync(src,[row(50),row(70)].join('\n'))
  assert.equal(record({...event('x'),transcript_path:src},2,now),undefined)
  const second=path.join(home,'second.jsonl')
  fs.writeFileSync(second,row(30).replace('"m"','"different"'))
  assert.equal(record({...event('y'),transcript_path:second},2,now),'dailyObservedTokens')
  assert.equal(record(event('z'),2,now),'transcript unavailable')
  assert.ok(!JSON.stringify(read()).includes('PRIVATE'))
})
test('audit correlates real decisions and marks gaps',async()=>{
  set({})
  const src=path.join(home,'log.jsonl')
  record(event('unique'),1)
  record({...event('unique'),tool_use_id:'two'},1)
  fs.writeFileSync(src,JSON.stringify({sessionId:'unique',type:'assistant',message:{content:['one','two','three'].map(id=>({id,type:'tool_use',name:'Task'}))}}))
  const {rows:[r]}=await require('../src/audit.cjs').audit(src,{all:true})
  assert.deepEqual([r.admitted,r.denied,r.unmatched],[1,1,1])
})

test('clock changes rebuild recent calls without resetting global totals', () => {
  const t = Date.UTC(2030, 0, 1, 20)
  set({ globalDailyCalls: 1 })
  assert.equal(record(event('reset-a'), 99, t), undefined)
  set({ globalDailyCalls: 1, dailyReset: '02:00' })
  assert.equal(record(event('reset-b'), 99, t + 1), 'globalDailyCalls')
  assert.equal(record(event('reset-a'), 99, t + 2), undefined)
})
test('pure admission thresholds are monotone for all call limits', () => {
  const { decideAdmission } = require('../src/admission.cjs')
  for (let limit = 1; limit <= 99; limit++) {
    for (let used = 0; used <= 100; used++) {
      assert.equal(decideAdmission({ globalDailyCalls: limit }, {
        limit: 99, globalCalls: () => used,
      }), used >= limit ? 'globalDailyCalls' : undefined)
    }
  }
})
