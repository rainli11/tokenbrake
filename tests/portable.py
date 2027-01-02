"""Exercise an extracted Windows app or the source tree in an isolated project."""
import datetime, json, os, shutil, subprocess, sys, uuid, urllib.request
from pathlib import Path

app = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]
node = app/'node.exe' if len(sys.argv)>1 else Path(shutil.which('node')).resolve()
cli = app/'cli.cjs'
tmp = str(Path.cwd()/uuid.uuid4().hex)
Path(tmp).mkdir()
try:
    root = Path(tmp)
    project = root/'测试 project'
    settings = project/'.claude/settings.local.json'
    settings.parent.mkdir(parents=True)
    settings.write_text('{"env":{"PRESERVE":"1"}}')
    log = root/'Claude/local-agent-mode-sessions/a/b/c/.claude/projects/session.jsonl'
    log.parent.mkdir(parents=True)
    calls = [dict(type='tool_use', id=str(i), name='Agent', input={}) for i in range(3)]
    row = dict(type='assistant', sessionId='demo', cwd=str(project),
               timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
               message=dict(id='m', content=calls, usage=dict(input_tokens=1)))
    log.write_text(json.dumps(row)+'\n')
    env = dict(os.environ, LOCALAPPDATA=tmp, BRAKE_HOME=str(root/'state'),
               CLAUDE_CONFIG_DIR=str(root/'config'), TOKENBRAKE_LAUNCHER='1')
    with subprocess.Popen([node,cli,'ui','--project',project,'--json'], cwd=project,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as server:
        try:
            origin, token = json.loads(server.stdout.readline())['url'].split('/#')
            assert origin.startswith('http://127.0.0.1:')
            http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            def post(route, **data):
                headers = {'Origin':origin, 'Authorization':'Bearer '+token,
                           'Content-Type':'application/json'}
                req = urllib.request.Request(origin+'/'+route, json.dumps(data).encode(), headers)
                with http.open(req,timeout=10) as response:
                    return json.load(response)

            assert post('state')['sourceLabel']=='Claude Desktop'
            assert len(post('audit',days=30)['rows'])==1
            assert post('apply',id=post('preview',action='install',limit=2)['id'])['limit']==2
            command = json.loads(settings.read_bytes())['hooks']['PreToolUse'][-1]['hooks'][0]['command']
            assert command == f'"{node.as_posix()}" --disable-warning=ExperimentalWarning "{cli.as_posix()}" hook 2 --tokenbrake-v2 || exit 2'

            def denied(i, session='demo', name='Agent'):
                event = dict(tool_name=name,session_id=session,tool_use_id=str(i),tool_input={},
                             cwd=str(project),hook_event_name='PreToolUse',permission_mode='default',
                             transcript_path=str(log))
                result = subprocess.run(command, shell=True, cwd=project, env=env, timeout=10,
                                        input=json.dumps(event).encode(),capture_output=True,check=True)
                assert not result.stderr, result.stderr
                if not result.stdout.strip():
                    return False
                return json.loads(result.stdout)['hookSpecificOutput']['permissionDecision']=='deny'

            assert not denied(0) and not denied(0) and not denied(1)
            assert denied(2) and not denied(3,name='Read')
            stats = post('audit',days=30)['rows'][0]
            assert (stats['admitted'],stats['denied'])==(2,1), stats
            limits = post('limits')
            assert limits['usage']['globalDailyCalls']==2
            limits['values']['globalDailyCalls']=2
            change = post('limits/preview',**limits)
            saved = post('limits/apply',id=change['id'])
            assert denied(4,'other')
            undo = post('limits/preview',revision=saved['revision'],undo=True)
            post('limits/apply',id=undo['id'])
            assert not denied(5,'other')
            assert post('limits')['usage']['globalDailyCalls']==3
            assert post('apply',id=post('preview',action='uninstall')['id'])['limit'] is None
            config = json.loads(settings.read_bytes())
            assert config['env']=={'PRESERVE':'1'} and not config.get('hooks')
        finally:
            server.stdin.close()
            try:
                assert server.wait(timeout=10)==0
            except subprocess.TimeoutExpired:
                server.kill()
                raise
finally:
    shutil.rmtree(tmp)
print('Portable integration passed')
