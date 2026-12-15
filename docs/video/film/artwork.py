"""Fetch the app marks and Fluent 3D symbols used in this demo library."""
import concurrent.futures as futures
import subprocess
from pathlib import Path

root=Path(__file__).resolve().parent/'assets'/'icons'
root.mkdir(parents=True,exist_ok=True)
sources={}
for name in ['vscode','figma','blender','notion','chrome','slack','windows11']:
    sources[name+'.svg']=f'devicons/devicon@v2.16.0/icons/{name}/{name}-original.svg'
for icon in ['file folder','headphone','framed picture','camera','compass','calendar','books','memo','gear','cloud','stopwatch']:
    sources[icon.replace(' ','_')+'.png']='microsoft/fluentui-emoji@main/assets/'+icon.capitalize().replace(' ','%20')+'/3D/'+icon.replace(' ','_')+'_3d.png'
def fetch(name):
    dst=root/name
    if dst.exists():return
    for prefix in ['https://cdn.jsdelivr.net/gh/','https://raw.githubusercontent.com/']:
        path=sources[name] if 'cdn' in prefix else sources[name].replace('@','/')
        res=subprocess.run(['curl.exe','-fsSL','--max-time','15',prefix+path],capture_output=True)
        if res.returncode==0 and (res.stdout.startswith(b'\x89PNG') or b'<svg' in res.stdout):
            dst.write_bytes(res.stdout);return
    print('unavailable:',name)
with futures.ThreadPoolExecutor(10) as pool:list(pool.map(fetch,sources))
print(len(list(root.glob('*'))),'items')
