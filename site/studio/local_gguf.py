"""Short-lived local llama.cpp inference. Keep assistant and render memory separate."""
from __future__ import annotations
import http.client
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

VERSION = 'b13876'
ARCHIVES = {
    'windows': ('win-vulkan-x64.zip','227f3851200b9dd7a9e9e1be385020ffbcb04a3307a6787c0f1ff24924fa4a86'),
    'mac': ('macos-arm64.tar.gz','00d8e5e170b6a7a8eee03b3ba10d630a93c9a533906bff896550b654cf65c1e8'),
}
FLAGS=getattr(subprocess,'CREATE_NO_WINDOW',0)
WEIGHT='Assistant/Qwen3-8B-Q4_K_M.gguf'


def executable(root):
    return Path(root)/'Tools'/('llama-'+VERSION)/('llama-server.exe' if os.name=='nt' else 'llama-server')


def install(root,progress,cancelled):
    import runtimes
    target=executable(root)
    if target.is_file():
        return
    if not (os.name=='nt' or (sys.platform=='darwin' and platform.machine()=='arm64')):
        raise ValueError('Use Windows x64 or Apple silicon for the compact assistant.')
    suffix,digest=ARCHIVES['windows' if os.name=='nt' else 'mac']
    url='https://github.com/ggml-org/llama.cpp/releases/download/'+VERSION+'/llama-'+VERSION+'-bin-'+suffix
    target.parent.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent.parent) as folder:
        temp=Path(folder)
        archive=temp/('runtime.zip' if suffix.endswith('.zip') else 'runtime.tar.gz')
        runtimes._download(url,digest,archive,cancelled,
            lambda size,total:progress(min(85,85*size/max(1,total)), 'Downloading the compact assistant runtime…'))
        tree=temp/'unpack'
        runtimes._extract(archive,tree,cancelled)
        bins=list(tree.rglob(target.name))
        if len(bins)!=1 or bins[0].is_symlink():
            raise ValueError('Invalid llama.cpp release layout.')
        source=bins[0].parent
        if os.name!='nt':
            bins[0].chmod(0o755)
        progress(92,'Checking the local inference runtime…')
        subprocess.run([bins[0],'--version'],check=True,cwd=source,creationflags=FLAGS,timeout=60,
                       stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        if target.parent.exists():
            raise ValueError('The assistant runtime folder already exists. Check your Tools directory.')
        source.rename(target.parent)
    progress(100,'Compact assistant ready.')


def _budget(free):
    # Q4_K_M for 36 transformer blocks, an output layer and 8K of KV space.
    # Leave headroom for the Vulkan context, scratch buffers and the desktop.
    return min(37, max(0, (free - 1536) // 170))


def _layers(binary=None):
    if sys.platform=='darwin':
        return 99
    nvidia=shutil.which('nvidia-smi')
    if nvidia:
        try:
            value=subprocess.check_output([nvidia,'--query-gpu=memory.free','--format=csv,noheader,nounits'],
                    timeout=8,creationflags=FLAGS,stderr=subprocess.DEVNULL,text=True)
            return _budget(int(value.strip().splitlines()[0]))
        except (OSError,ValueError,IndexError,subprocess.SubprocessError):
            pass
    # Vulkan also covers AMD and systems with no nvidia-smi on PATH.
    if binary:
        try:
            output=subprocess.check_output([str(binary),'--list-devices'],cwd=binary.parent,timeout=8,
                    creationflags=FLAGS,stderr=subprocess.STDOUT,text=True,errors='replace')
            match=re.search(r'Vulkan\d+:.*?,\s*(\d+) MiB free',output)
            if match:return _budget(int(match[1]))
        except (OSError,ValueError,subprocess.SubprocessError):
            pass
    return 0


def _offload_status(stream, state):
    # Keep only the runtime's startup counter, never diagnostics or prompt text.
    try:
        with stream:
            while True:
                line=stream.readline(4096)
                if not line or not isinstance(line,bytes):break
                match=re.search(rb'offloaded (\d+)/(\d+) layers to GPU',line)
                if match:
                    done,total=map(int,match.groups())
                    state['device']=f'GPU · {done}/{total} layers' if done else 'CPU'
    except (OSError,ValueError):
        pass


def _port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        return sock.getsockname()[1]


def _request(port,key,path,body=None,timeout=3):
    client=http.client.HTTPConnection('127.0.0.1',port,timeout=timeout)
    try:
        headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'}
        client.request('POST' if body else 'GET',path,body,headers)
        response=client.getresponse()
        return response.status,response.read(1024*1024)
    finally:
        client.close()


def _complete(binary,weight,history,thinking,layers,progress,cancelled):
    from assistant import Invalid
    port=_port()
    key=secrets.token_urlsafe(32)
    command=[str(binary),'-m',str(weight),'--host','127.0.0.1','--port',str(port),'--no-webui',
             '--jinja','--offline','--no-warmup','--parallel','1','--ctx-size','8192',
             '--threads',str(min(4,max(1,(os.cpu_count() or 4)//2))),'-ngl',str(layers),
             '--verbosity','4','--poll','0','--poll-batch','0','--ubatch-size','256','--batch-size','512',
             '--reasoning-format','deepseek','--reasoning','on' if thinking else 'off',
             '--reasoning-budget','256' if thinking else '0']
    env={k:v for k,v in os.environ.items() if not k.startswith(('LLAMA_','HF_','OPENAI_','ANTHROPIC_','XAI_','GROK_','VIDEOGEN_'))}
    with tempfile.TemporaryDirectory() as temp:
        auth=Path(temp)/'key'
        auth.write_text(key+'\n',encoding='ascii')
        command+=['--api-key-file',str(auth)]
        proc=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                              stderr=subprocess.PIPE,cwd=binary.parent,creationflags=FLAGS,env=env)
        state={'device':'Local' if layers else 'CPU'}
        monitor=threading.Thread(target=_offload_status,args=(proc.stderr,state),daemon=True)
        monitor.start()
        try:
            deadline=time.monotonic()+150
            while time.monotonic()<deadline:
                if cancelled():return ''
                if proc.poll() is not None:
                    raise RuntimeError('Local inference runtime exited during startup.')
                try:
                    if _request(port,key,'/health')[0]==200:break
                except (OSError,http.client.HTTPException):pass
                time.sleep(.25)
            else:raise RuntimeError('Assistant startup timed out.')
            if proc.poll() is not None:raise RuntimeError('Assistant closed before the request.')
            device=state['device']
            progress(('Planning' if thinking else 'Working')+' · Qwen3 8B · '+device+'…')
            body=json.dumps(dict(model='local',messages=history,stream=False,
                            max_tokens=1800 if thinking else 1152,
                            temperature=.5 if thinking else .1,top_p=.95,top_k=20,seed=42,
                            chat_template_kwargs={'enable_thinking':bool(thinking)})).encode()
            results=[]
            def respond():
                try:results.append(_request(port,key,'/v1/chat/completions',body,timeout=600))
                except (OSError,http.client.HTTPException):results.append((503,b''))
            worker=threading.Thread(target=respond,daemon=True)
            worker.start()
            started=time.monotonic()
            reported=-1
            while worker.is_alive():
                worker.join(.3)
                if cancelled():return ''
                if proc.poll() is not None:raise RuntimeError('Inference stopped.')
                seconds=int(time.monotonic()-started)
                if seconds>=10 and seconds//5!=reported:
                    reported=seconds//5
                    device=state['device']
                    progress(f'Qwen3 8B on {device} · {seconds//60}:{seconds%60:02d}')
                if layers and seconds>=180:
                    raise RuntimeError('GPU plan time limit reached.')
            status,raw=results[0]
            if status==400 or status==413:
                raise Invalid('This conversation is too long for the compact model. Start a new chat or shorten it.')
            if status!=200:raise RuntimeError('Inference unavailable.')
            try:
                choice=json.loads(raw)['choices'][0]
                answer=choice['message']['content'] or ''
                if choice.get('finish_reason')=='length' or '<think>' in answer and '</think>' not in answer:
                    raise Invalid('The local response was cut short. Try a smaller request.')
                answer=answer.rsplit('</think>',1)[-1].strip()
                if not answer:raise Invalid('Qwen could not finish this plan. Try a shorter request.')
                progress('Qwen3 8B · '+state['device'])
                return answer
            except (IndexError,KeyError,TypeError,json.JSONDecodeError) as exc:
                raise Invalid('Unexpected response from the local assistant.') from exc
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:proc.wait(10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            monitor.join(timeout=1)


def generate(app,instructions,messages,thinking,progress,cancelled):
    from assistant import Invalid
    binary=executable(app.root)
    weight=app.models.find(WEIGHT)
    if not binary.is_file() or not weight.is_file():
        raise Invalid('Install Qwen3 8B · Compact from Models first.')
    history=[dict(role='system',content=instructions)]
    for msg in messages:
        history.append(dict(role=msg['role'],content=msg['content'].replace('<|','< |').replace('|>','| >')))
    rendering=bool(getattr(app,'current',None))
    layers=0 if rendering else _layers(binary)
    for offload in ([layers,0] if layers else [0]):
        if cancelled():return ''
        mode=('GPU acceleration' if offload>=37 else f'GPU + CPU · {offload} layers') if offload else (
            'CPU · render in progress' if rendering else 'CPU · GPU unavailable' if layers else 'CPU · insufficient free GPU memory or no GPU')
        progress('Loading Qwen3 8B · '+mode+'…')
        try:
            return _complete(binary,weight,history,thinking,offload,progress,cancelled)
        except Invalid:
            raise
        except (OSError,RuntimeError,subprocess.SubprocessError):
            if offload==0:
                raise Invalid('Could not start Qwen3 8B. Check the model runtime and free memory.') from None
