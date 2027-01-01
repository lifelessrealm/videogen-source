"""Live hardware telemetry and desktop network preferences."""
import ctypes
import time
import os
import platform
import shutil
import subprocess
import threading

BLOCKED = "Offline mode is on. Open Studio status to enable online features."


class Network:
    def __init__(self, data):
        self.file = data / "offline-mode"
        self.offline = self.file.exists()
        self.lock = threading.Lock()
        self.busy = 0

    def call(self, service, payload, run):
        """Route native operations through the same gate as model downloads."""
        if not isinstance(payload, dict):
            return {"error":"Invalid request."}
        action = payload.get("action")
        local = (service=="cloud" and action in ("status","remove","clear","save","session")
                 or service=="assistant" and (action in ("models","poll","cancel")
                     or action=="start" and payload.get("provider","local")=="local")
                 or service=="updates" and action in ("ready","state","status","automatic","later")
                 or service=="connectors" and action in ("disconnect","cancelSignIn","status"))
        if local:
            return run(payload)
        with self.lock:
            if self.offline:
                return dict(status="error", error=BLOCKED)
            self.busy += 1
        try:
            return run(payload)
        finally:
            with self.lock:
                self.busy -= 1

    def set(self, app, enabled):
        if type(enabled) is not bool:
            raise ValueError("Choose an offline mode setting.")
        with app.lock, self.lock:
            # A cancelled provider request can still be waiting on a remote response.
            worker = getattr(app.assistant, "thread", None)
            if enabled and (self.busy or app.models.busy or app.assistant.result.get("status")=="running"
                            or (worker is not None and worker.is_alive())):
                raise ValueError("Finish the active model or connection task first.")
            if enabled:
                self.file.touch()
            else:
                self.file.unlink(missing_ok=True)
            self.offline = enabled
            return dict(offline=self.offline)


def _read(*args):
    return subprocess.check_output(args, timeout=3, creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),
                                   stderr=subprocess.DEVNULL, text=True).strip()


_sample_lock = threading.Lock()
_last_cpu = None


def _cpu():
    global _last_cpu
    if platform.system() == 'Darwin':
        # macOS reports each process as a fraction of one logical core.
        total = sum(float(v) for v in _read('/bin/ps','-A','-o','%cpu=').split())
        return min(100, round(total / (os.cpu_count() or 1)))
    def sample():
        if os.name == 'nt':
            idle, kernel, user = (ctypes.c_ulonglong() for i in range(3))
            if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle),ctypes.byref(kernel),ctypes.byref(user)):
                raise OSError('CPU counters unavailable')
            return idle.value, kernel.value + user.value
        with open('/proc/stat') as f:
            ticks = [int(v) for v in f.readline().split()[1:9]]
        return sum(ticks[3:5]),sum(ticks)
    with _sample_lock:
        if not _last_cpu or time.monotonic() - _last_cpu[0] > 10:
            _last_cpu = (time.monotonic(), *sample())
            time.sleep(.15)
        _, old_idle, old_total = _last_cpu
        idle, total = sample()
        if total <= old_total:
            return None
        _last_cpu = (time.monotonic(), idle, total)
        return max(0, min(100, round(100*(1 - (idle-old_idle)/(total-old_total)))))


def hardware(app):
    total, _, space=shutil.disk_usage(app.root)
    result=dict(offline=app.network.offline, threads=os.cpu_count() or 1, gpu=app.gpu,
                free=space, disk=total, system=platform.system(), gpus=[])
    try:
        if os.name=="nt":
            class Memory(ctypes.Structure):
                _fields_=[("length",ctypes.c_uint32),("load",ctypes.c_uint32),("total",ctypes.c_uint64),
                          ("free",ctypes.c_uint64),("other",ctypes.c_uint64*5)]
            mem=Memory()
            mem.length=ctypes.sizeof(mem)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):
                result.update(ram=mem.total, available=mem.free)
        elif platform.system()=="Darwin":
            import re
            data=_read("/usr/bin/vm_stat")
            page=int(re.search(r"page size of (\d+)",data)[1])
            available=sum(int(x) for x in re.findall(r"Pages (?:free|inactive|speculative):\s+(\d+)",data))*page
            result.update(ram=int(_read("/usr/sbin/sysctl","-n","hw.memsize")), available=available)
        elif os.path.exists("/proc/meminfo"):
            with open("/proc/meminfo") as f:
                info=dict((a.strip(":"),int(b)*1024) for a,b,*_ in (ln.split() for ln in f))
            result.update(ram=info["MemTotal"],available=info["MemAvailable"])
    except (OSError,AttributeError,KeyError,TypeError,ValueError,subprocess.SubprocessError):
        pass
    try:
        result['cpu'] = _cpu()
    except (OSError,AttributeError,ValueError,IndexError,subprocess.SubprocessError):
        pass
    smi=shutil.which("nvidia-smi")
    if smi:
        try:
            data=_read(smi,"--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu",
                       "--format=csv,noheader,nounits")
            for row in data.splitlines():
                name, *values=[v.strip() for v in row.rsplit(",",4)]
                used,capacity,usage,temp=[int(v) if v.isdecimal() else None for v in values]
                result["gpus"].append(dict(name=name,used=used,capacity=capacity,usage=usage,temp=temp))
        except (OSError,ValueError,subprocess.SubprocessError):
            pass
    return result


def handle(app,payload):
    if payload.get("action")=="hardware":
        return hardware(app)
    if payload.get("action")=="offline":
        return app.network.set(app,payload.get("enabled"))
    raise ValueError("Unknown system command.")
