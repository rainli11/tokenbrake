"""Run a real Claude Code client against a synthetic Messages API."""
import json, os, pathlib, subprocess, http.server, threading, sys, uuid, shutil
app = pathlib.Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) > 2 else pathlib.Path(__file__).resolve().parents[1] / 'cli.cjs'
node = str(pathlib.Path(sys.argv[3]).resolve(strict=True)) if len(sys.argv) > 3 else 'node'
exe = pathlib.Path(sys.argv[1]).resolve(strict=True)

class Server(http.server.BaseHTTPRequestHandler):
 count=0
 denied=False
 def log_message(self,*a):pass
 def do_POST(self):
  r=json.loads(self.rfile.read(int(self.headers['content-length'])))
  Server.count+=1
  tools=[t.get('name') for t in r.get('tools',[])]
  delegate='Agent' in tools and Server.count<=4 and not getattr(Server,'issued',False)
  if 'Delegation limit reached' in json.dumps(r.get('messages')): Server.denied=True
  if delegate:Server.issued=True
  payload=dict(id='msg_test'+str(Server.count),type='message',role='assistant',model=r.get('model','test'),usage=dict(input_tokens=10,output_tokens=1),stop_reason=None,stop_sequence=None,content=[])
  items=[dict(type='tool_use',id='toolu_test'+str(i),name='Agent',input={'description':'Local fixture '+str(i),'prompt':'Reply OK','subagent_type':'general-purpose'}) for i in range(2)] if delegate else [dict(type='text',text='OK')]
  stop='tool_use' if delegate else 'end_turn'
  self.send_response(200)
  if r.get('stream'):
   self.send_header('Content-Type','text/event-stream');self.end_headers()
   def send(t,**kw):
    self.wfile.write(('event: '+t+'\ndata: '+json.dumps(dict(type=t,**kw))+'\n\n').encode())
   send('message_start',message=payload)
   for i,item in enumerate(items):
    send('content_block_start',index=i,content_block={**item,'input':{}} if delegate else dict(type='text',text=''))
    send('content_block_delta',index=i,delta=dict(type='input_json_delta',partial_json=json.dumps(item['input'])) if delegate else dict(type='text_delta',text='OK'))
    send('content_block_stop',index=i)
   send('message_delta',delta=dict(stop_reason=stop,stop_sequence=None),usage=dict(output_tokens=10))
   send('message_stop')
  else:
   self.send_header('Content-Type','application/json');self.end_headers()
   self.wfile.write(json.dumps({**payload,'content':items,'stop_reason':stop}).encode())

def exercise(base, server):
    env = {k:v for k,v in os.environ.items() if k.upper() in
           ('PATH','PATHEXT','SYSTEMROOT','COMSPEC','TEMP','TMP','WINDIR','LANG','LOCALAPPDATA','CLAUDE_CODE_GIT_BASH_PATH')}
    env.update(HOME=str(base), USERPROFILE=str(base), BRAKE_HOME=str(base/'state'),
               CLAUDE_CONFIG_DIR=str(base/'config'), ANTHROPIC_API_KEY='loopback-test',
               ANTHROPIC_BASE_URL='http://127.0.0.1:'+str(server.server_port),
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', DISABLE_AUTOUPDATER='1',
               NO_PROXY='127.0.0.1,localhost', HTTPS_PROXY='http://127.0.0.1:1',
               HTTP_PROXY='http://127.0.0.1:1')
    project=base/'fixture project'
    project.mkdir()
    def cli(*args):
        return json.loads(subprocess.check_output([node,str(app),*args,'--json'],env=env,cwd=project))
    cli('install','1','--project','.')
    def run_client(persist=False):
        Server.issued = Server.denied = False
        Server.count = 0
        return subprocess.run([str(exe),'-p','Use Agent twice to reply OK','--model','sonnet',
         '--setting-sources','local','--tools','Agent','--max-turns','4',
         *([] if persist else ['--no-session-persistence']),'--debug-file',str(base/'debug.log')],
         env=env,cwd=project,stdin=subprocess.DEVNULL,capture_output=True,timeout=60)
    result=run_client()
    rows=cli('history')
    print('client exit',result.returncode,'model requests',Server.count,'denial seen',Server.denied,
          'decisions',[r['decision'] for r in rows])
    if not rows and (base/'debug.log').exists():
        debug=(base/'debug.log').read_text(errors='replace')
        blocked = sum('PreToolUse:Agent' in line and 'EPERM' in line and
                      'uv_spawn' in line and 'Hook failed to run' in line
                      for line in debug.splitlines())
        if blocked:
            raise RuntimeError(f'Claude could not start the Agent hook shell ({blocked} EPERM failures). '
                               'No decisions recorded. Live enforcement is unverified.')
        print('Agent hook mentioned:', 'PreToolUse:Agent' in debug)
    assert result.returncode==0 and Server.denied
    assert sorted(r['decision'] for r in rows)==['ALLOW','DENY']
    assert all(r['live'] for r in rows)
    assert cli('doctor','--project','.','--live')['ok']
    cli('uninstall','--project','.')
    control=run_client()
    assert control.returncode==0 and Server.issued and not Server.denied
    assert cli('history')==rows
    print('PASS: post-uninstall run produced no new decisions or denial')
    assert not json.loads((project/'.claude/settings.local.json').read_text()).get('hooks')
    (base/'state'/'limits.json').write_text('{"dailyObservedTokens":10000000}')
    cli('install','1','--project','.')
    result=run_client(persist=True)
    assert result.returncode==0 and Server.denied
    persistent=cli('history')[len(rows):]
    print('persistent decisions',[(r['decision'],r['reason']) for r in persistent])
    assert sorted(r['decision'] for r in persistent)==['ALLOW','DENY']
    checks=cli('doctor','--project','.','--metering')['checks']
    detail=next(c['detail'] for c in checks if c['name']=='metering')
    observed={r['event'] for r in detail['samples']}
    print('Observed client events',sorted(observed))
    assert 'sample:Stop' in observed and 'sample:PostToolUse' in observed
    assert any(r['offset']>0 for r in detail['cursors'])
    cli('uninstall','--project','.')

base=pathlib.Path.cwd()/('fixture-'+uuid.uuid4().hex)
base.mkdir()
try:
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),Server) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try: exercise(base,server)
        finally: server.shutdown()
finally:
    shutil.rmtree(base)
