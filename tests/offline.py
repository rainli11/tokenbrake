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
        data=json.loads(result.stdout)
        assert data['requests']==5 and data['historyUnavailable']
        assert all(r['unmatched'] is None for r in data['rows'])
    run('install','2','--project',tmp,'--dry-run',ok=False)
    run('scan','14','--all',ok=False)
    run('scan','--demo','--share-safe','--names',ok=False)
    assert ledger.read_bytes()==b'broken database'*50
    ledger.unlink()
    major=int(subprocess.check_output(['node','-p','process.versions.node.split(".")[0]']))
    run('install','2','--project',tmp,'--dry-run',ok=major>=22)
    assert not ledger.exists() and not (home/'.claude').exists()
    if major>=22:
        config=home/'.claude'/'settings.local.json'
        config.parent.mkdir()
        config.write_text('{"disableAllHooks":true}')
        run('install','2','--project',tmp,ok=False)
        assert not ledger.exists() and json.loads(config.read_text())=={'disableAllHooks':True}
        config.unlink()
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
