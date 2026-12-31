import json, os, pathlib, subprocess, uuid, shutil
app = pathlib.Path(__file__).resolve().parents[1]/'cli.cjs'
tmp=str(app.parent/uuid.uuid4().hex)
os.mkdir(tmp)
try:
    home = pathlib.Path(tmp)
    env = dict(os.environ, BRAKE_HOME=tmp)
    def run(*args, payload=None, ok=True):
        r = subprocess.run(['node', str(app), *args], input=json.dumps(payload).encode(),
                           capture_output=True, cwd=tmp, env=env)
        assert (r.returncode == 0) == ok, (args, r.stderr, r.stdout[:250])
        return r
    ledger = home/'ledger.sqlite'
    ledger.write_bytes(b'broken database'*50)
    (home/'limits.json').write_text('{"autoGC":true}')
    run('scan','--invalid',ok=False)
    for cmd in ['scan','replay']:
        result = run(cmd,str(app.parent/'sample.jsonl'),'--all','--json')
        assert json.loads(result.stdout)['requests']==5
    assert ledger.read_bytes()==b'broken database'*50
    ledger.unlink()
    major=int(subprocess.check_output(['node','-p','process.versions.node.split(".")[0]']))
    if major>=22:
        e=dict(session_id='s',tool_name='Agent',tool_use_id='1')
        r=run('hook','1',payload=e)
        assert not r.stderr and not r.stdout, r.stderr
        run('install','1','--project',tmp)
        r=run('doctor','--project',tmp,'--json')
        assert not r.stderr and json.loads(r.stdout)['enforcement']=='unverified'
        if os.environ.get('CI'):
            probe=json.loads(run('doctor','--project',tmp,'--probe','--json').stdout)
            assert all(item['valid'] for item in next(c['detail'] for c in probe['checks'] if c['name']=='isolatedProbe'))
        (home/'limits.json').write_text('{"dailyObservedTokens":100}')
        src=home/'a.jsonl'
        src.write_text('{}\n')
        r=run('meter',payload=dict(hook_event_name='Stop',transcript_path=str(src)))
        assert not r.stderr,r.stderr
        e['tool_use_id']='2'
        r=run('hook','1',payload=e)
        assert b'METERING_UNAVAILABLE' in r.stdout and not r.stderr
        env['BRAKE_HOME']='relative'
        assert b'deny' in run('hook','1',payload=e).stdout
        assert not (home/'relative').exists()
finally:
    shutil.rmtree(tmp)
print('PASS offline isolation and runtime checks')
