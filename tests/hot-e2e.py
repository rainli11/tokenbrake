import json
import os
from pathlib import Path
import subprocess
import uuid, shutil
import time

root = Path(__file__).resolve().parents[1]
directory = str(root / ('latency ' + uuid.uuid4().hex))
Path(directory).mkdir()
try:
    env = dict(os.environ, BRAKE_HOME=directory)
    config = json.loads(subprocess.check_output(
        ['node', str(root / 'cli.cjs'), 'config', '99'], env=env))
    command = config['hooks']['PreToolUse'][0]['hooks'][0]['command']
    (Path(directory) / 'limits.json').write_text('{"globalDailyCalls": 500}')
    samples = []
    for i in range(40):
        event = dict(tool_name='Agent', tool_use_id=str(i), session_id='perf', cwd=directory)
        start = time.perf_counter()
        result = subprocess.run(command, shell=True, cwd=directory, env=env,
            input=json.dumps(event).encode(), timeout=6, capture_output=True, check=True)
        samples.append(round(1000 * (time.perf_counter() - start), 2))
        assert not result.stderr and not result.stdout, (result.stderr, result.stdout)
    samples.sort()
    print(dict(platform=os.name, samples=len(samples), p50=samples[19], p95=samples[37], p99=samples[39]))
    assert samples[37] < float(os.getenv('TOKENBRAKE_HOOK_P95_MS', '300')), 'Hook P95 exceeded budget'
finally:
    shutil.rmtree(directory)
