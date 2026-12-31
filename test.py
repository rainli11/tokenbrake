import concurrent.futures as cf, subprocess, os, json, pathlib
app=pathlib.Path(__file__).with_name('cli.cjs')
import uuid, shutil
d=app.parent/uuid.uuid4().hex
d.mkdir()
try:
 def run(*args,data=None):
  return subprocess.check_output(['node',str(app),*args],input=json.dumps(data).encode(),env=dict(os.environ,BRAKE_HOME=str(d))).decode()
 def call(i,s='a',tool='Agent'):
  return run('hook',data=dict(session_id=s,tool_name=tool,tool_use_id=str(i),tool_input=dict(prompt='PRIVATE')))
 def check_concurrency():
  with cf.ThreadPoolExecutor(16) as pool:
   rows=list(pool.map(call,range(16)))
  with cf.ThreadPoolExecutor(12) as pool:
   assert not any(pool.map(lambda _:call(50,'retry'),range(12)))
  assert not call(51,'retry') and call(52,'retry')
  assert rows.count('')==2,rows[:2]
  denied=[json.loads(r)['hookSpecificOutput'] for r in rows if r]
  assert all(r['permissionDecision']=='deny' for r in denied)
  assert not call(rows.index('')) and not call(21,'b') and not call(22,'a','Read')
  import hashlib
  key=hashlib.sha256(b'a').hexdigest()[:16]
  assert key not in str(denied)
  try: run('grant',key,'1')
  except subprocess.CalledProcessError: pass
  else: raise AssertionError('non-interactive grant allowed')
  import sqlite3
  with sqlite3.connect(d/'ledger.sqlite') as conn:
   conn.execute('UPDATE sessions SET extra=extra+1 WHERE id=?',(key,))
  conn.close()
  assert not call(23) and call(24,'a','Task')
  assert key in run('status') and json.loads(run('config'))['hooks']['PreToolUse']
  assert all(b'PRIVATE' not in p.read_bytes() for p in pathlib.Path(d).rglob('*') if p.is_file())
  print('PASS 16 concurrent, retry, isolation, unrelated tool, grant, Task, privacy, config')

  return key
 key=check_concurrency()
 def check_global_budget():
  folder=d/'shared'
  folder.mkdir()
  (folder/'limits.json').write_text('{"globalDailyCalls":3}')
  def attempt(i):
   return subprocess.check_output(['node',str(app),'hook','9'],env=dict(os.environ,BRAKE_HOME=str(folder)),input=json.dumps(dict(session_id=str(i),tool_name='Task',tool_use_id='t')).encode())
  with cf.ThreadPoolExecutor(12) as pool:
   results=list(pool.map(attempt,range(12)))
  assert results.count(b'')==3
  assert sum(b'globalDailyCalls' in r for r in results)==9
 check_global_budget()
 import datetime
 def check_meter():
  folder=d/'meter space'
  folder.mkdir()
  env=dict(os.environ,BRAKE_HOME=str(folder))
  file=folder/'shared.jsonl'
  file.touch()
  cfg=folder/'limits.json'
  cfg.write_text('{"dailyObservedTokens":10000}')
  import threading
  writer=threading.Lock()
  def attempt(i):
   row=dict(type='assistant',sessionId='x',timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),message=dict(id=str(i),usage=dict(input_tokens=1)))
   with writer, file.open('ab') as out: out.write((json.dumps(row)+'\n').encode())
   event=dict(session_id='x',tool_name='Agent',tool_use_id=str(i),transcript_path=str(file))
   return subprocess.check_output(['node',str(app),'hook','40'],env=env,input=json.dumps(event).encode())
  with cf.ThreadPoolExecutor(32) as pool:
   results=list(pool.map(attempt,range(32)))
  assert not any(results),results
  for name in ['Stop','SubagentStop','PostToolUse']:
   event=dict(hook_event_name=name,transcript_path=str(file))
   subprocess.run(['node',str(app),'meter','--tokenbrake-v2'],env=env,input=json.dumps(event).encode(),check=True)
  import sqlite3
  with sqlite3.connect(folder/'ledger.sqlite') as conn:
   tokens=conn.execute('select sum(tokens) from volume').fetchone()[0]
  conn.close()
  assert tokens==32,tokens
  cfg.write_text('{')
  for args in [('history',),('status',),('scan',str(file))]:
   json.loads(subprocess.check_output(['node',str(app),*args,'--json'],env=env))
  file.unlink()
  print('PASS 32 concurrent growing transcript and damaged limits')
 check_meter()
 cfg=d/'.claude'/'settings.local.json'
 cfg.parent.mkdir()
 (d/'.git').mkdir()
 old={'hooks':{'PreToolUse':[{'matcher':'Read','hooks':[]}]},'other':True}
 cfg.write_text(json.dumps(old))
 for _ in range(2):subprocess.check_call(['node',str(app),'install','1'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)))
 handlers=json.loads(cfg.read_text())['hooks']['PreToolUse']
 assert len(handlers)==2
 cmd=handlers[-1]['hooks'][0]['command']
 assert cmd.endswith('cli.cjs" hook 1 --tokenbrake-v2 || exit 2')
 subprocess.check_call(['node',str(app),'doctor'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)))
 for i in range(2):
  out=subprocess.check_output(cmd,shell=True,cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)),input=json.dumps(dict(session_id='integration',tool_name='Agent',tool_use_id=str(i))).encode())
  assert bool(out)==bool(i)
 subprocess.check_call(['node',str(app),'uninstall'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)))
 assert json.loads(cfg.read_text())==old
 subprocess.check_call(['node',str(app),'restore','--original'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)))
 assert json.loads(cfg.read_text())==old
 record=json.loads((app.parent/'example.jsonl').read_text().splitlines()[0])
 record['timestamp']=datetime.datetime.now(datetime.timezone.utc).isoformat()
 record['message']['content'][0]['input']='SECRET TEST'
 first=json.dumps(record)
 record['message']['usage']['output_tokens']=777
 (d/'log.jsonl').write_text(first+'\n'+json.dumps(record)+'\n'+'oops\n')
 subprocess.check_call(['node',str(app),'scan','.'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d)))
 html=next((d/'reports').glob('*.html')).read_text(encoding='utf8')
 assert '"output":777' in html and '"input":2160' in html
 assert 'SECRET TEST' not in html and '"calls":1' in html and '"skipped":1' in html
 for mode in ['scan','replay']:
  out=run(mode,str(app.parent/'sample.jsonl'),'--all','--cache') if mode=='replay' else subprocess.check_output(['node',str(app),mode,str(app.parent/'sample.jsonl'),'--all','--cache'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d))).decode()
  assert '"requests":5,"over":3' in out
 assert '"cached":1' in out
 for args in [('unknown',),('grant',key,'0'),('grant','invalid','2')]:
  try: run(*args)
  except subprocess.CalledProcessError: pass
  else: raise AssertionError(args)
 share=json.loads(subprocess.check_output(['node',str(app),'scan','.','--share-safe','--json'],cwd=d,env=dict(os.environ,BRAKE_HOME=str(d))))
 assert share['rows'][0]['id']=='row-1' and not share['rows'][0]['patterns']
 assert share['rows'][0]['last'] is None and share['rows'][0]['project']=='hidden'
 assert 'forecastUSD' not in share and 'avg' not in share and 'estimatedUSD' not in share['rows'][0]
 assert 'SECRET TEST' not in (d/'reports'/share['file']).read_text()
 assert key in run('status','--json')
 # Abrupt termination with an open write transaction must not strand a lock or slot.
 child=subprocess.run(['node','-e',"""const db=require('./src/db.cjs');db.write(c=>{c.exec('UPDATE sessions SET used=999');process.exit(77)})"""],cwd=app.parent,env=dict(os.environ,BRAKE_HOME=str(d)))
 assert child.returncode==77
 assert all(row['used']!=999 for row in json.loads(run('status','--json')))
 assert not call(88,'after-crash')
 print('PASS install, hook command, uninstall, scan, privacy, crash recovery')

finally: shutil.rmtree(d)

import sys
subprocess.check_call([sys.executable, str(app.parent/'tests'/'offline.py')])
