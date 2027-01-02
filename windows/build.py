"""Build the portable Windows x64 folder. Pass the extracted official Node 24.15.0 directory and a new output directory."""
from pathlib import Path
import os, subprocess, sys, shutil, hashlib, json

root = Path(__file__).resolve().parents[1]
runtime, out = [Path(v).resolve() for v in sys.argv[1:]]
for name, expected in {
    "node.exe": "3331e1ffe19874215472217c5e94f5a0c6d8e18c4ac7111d3937aa0ad5e9b4a5",
    "LICENSE": "8efdacdc1cfa3460aeb7fe98e3c54337b971d5da70e6eee292b73b981acb220c"
}.items():
    if hashlib.sha256((runtime/name).read_bytes()).hexdigest() != expected:
        raise SystemExit("Expected official node-v24.15.0-win-x64 " + name)
# Run the entire suite with the exact runtime being packaged, before producing an archive.
tests=json.loads((root/'package.json').read_text())['scripts']['test'].split(' && ')
for command in tests:
    if not command.startswith('node tests/'):
        raise SystemExit('Review test gate before building')
    suite=command[5:]
    subprocess.run([str(runtime/'node.exe'),suite],cwd=root,check=True,timeout=120)
out.mkdir(parents=True,exist_ok=False)
app=out/"app"
app.mkdir()
compiler=Path(os.environ["WINDIR"])/"Microsoft.NET/Framework64/v4.0.30319/csc.exe"
subprocess.run([str(compiler),"/nologo","/target:winexe","/platform:x64","/codepage:65001",
                "/out:"+str(out/"TokenBrake.exe"),str(root/"windows/Launcher.cs")],check=True)
for folder, pattern in [("src","*.cjs"),("templates","*.html")]:
    (app/folder).mkdir()
    for f in (root/folder).glob(pattern):
        shutil.copyfile(f,app/folder/f.name)
for name in ["package.json","cli.cjs","sample.jsonl","example.jsonl","prices.example.json",
             "limits.example.json","LICENSE","README.md","README.zh-CN.md","CHANGELOG.md","dashboard.png"]:
    shutil.copyfile(root/name,app/name)
shutil.copyfile(root/"RELEASE-CHECKLIST.zh-CN.md",app/"RELEASE-CHECKLIST.zh-CN.md")
(app/"assets").mkdir()
for name in ["demo.gif","overview.png","details.png"]:
    shutil.copyfile(root/"assets"/name,app/"assets"/name)
shutil.copyfile(runtime/"node.exe",app/"node.exe")
shutil.copyfile(runtime/"LICENSE",app/"LICENSE-node.txt")
shutil.copyfile(root/"windows/Start.txt",out/"Start.txt")
subprocess.run([str(out/"TokenBrake.exe"),"--self-test"],timeout=32,check=True)
subprocess.run([sys.executable,'-X','utf8',str(root/'tests/portable.py'),str(app)],cwd=root,timeout=100,check=True)
archive=shutil.make_archive(str(out),"zip",out.parent,out.name)
print(json.loads((app/"package.json").read_text())["version"],hashlib.sha256(Path(archive).read_bytes()).hexdigest())
