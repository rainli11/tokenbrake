const fs=require('node:fs'),path=require('node:path')
function render(data){
  const payload=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
  return fs.readFileSync(path.join(__dirname,'../templates/view.html'),'utf8').replace('DATA_HERE',()=>payload)
}
function report(data){
  const file=data.demo&&!fs.existsSync('preview.html')?'preview.html':'tokenbrake-'+Date.now()+'.html'
  fs.writeFileSync(file,render(data),{mode:0o600,flag:'wx'})
  console.log(file)
}
module.exports={render,report}
