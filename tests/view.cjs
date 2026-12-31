const test=require('node:test'),assert=require('node:assert/strict')
const {render}=require('../src/report.cjs')
test('dashboard paging, sorting, filter and exported rows',async()=>{
  const rows=Array.from({length:101},(_,i)=>({id:'s'+i,project:'<b>',first:0,last:0,patterns:[],calls:i,
    input:i,read:0,output:0,write:0,total:i,messages:i,repeats:0,delegationRepeats:0,toolRepeats:0,admitted:0,denied:0,unmatched:i}))
  const script=render({rows,limit:99}).split('<script>')[1].split('</script>')[0]
  const elements={sort:{value:'calls'}}
  let blob
  require('node:vm').runInNewContext(script,{
    document:{getElementById:id=>elements[id]??={},createElement:()=>({click(){}})},
    Blob,URL:{createObjectURL:b=>{blob=b}},setTimeout(){}
  })
  assert.equal(elements.page.textContent,'1 / 3')
  assert.equal(elements.body.innerHTML.match(/<summary>/g).length,50)
  assert.ok(elements.body.innerHTML.includes('&lt;b&gt; / s100'))
  elements.next.onclick()
  assert.equal(elements.page.textContent,'2 / 3')
  elements.filter.checked=true
  elements.filter.onchange()
  assert.equal(elements.page.textContent,'1 / 1')
  elements.export.onclick()
  const csv=(await blob.text()).split('\r\n')
  assert.equal(csv.length,2)
  assert.ok(csv[1].startsWith('s100,'))
})

test('demo visibly distinguishes unavailable history from zero denials',async()=>{
  const fs=require('node:fs'),path=require('node:path')
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'view-'))
  process.env.BRAKE_HOME=dir
  try{
    const data=await require('../src/audit.cjs').audit('--demo')
    const {render,redact}=require('../src/report.cjs')
    const elements={sort:{value:'calls'}}
    require('node:vm').runInNewContext(render(data).split('<script>')[1].split('</script>')[0],{
      document:{getElementById:id=>elements[id]??={}},Blob,URL,setTimeout
    })
    assert.match(elements.history.textContent,/no live hook decisions/)
    assert.doesNotMatch(elements.body.innerHTML,/denied null|admitted null/)
    assert.match(elements.body.innerHTML,/Hook matching unavailable/)
    assert.doesNotMatch(render(redact(data)),/<th>denied|<td>null/)
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
