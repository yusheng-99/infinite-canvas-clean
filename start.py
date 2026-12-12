"""Start/stop the canvas and its private Python backend together."""
from __future__ import annotations

import argparse
import csv
import ctypes
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / "data/runtime"
STATE = RUNTIME / "processes.json"
STOP = RUNTIME / "stop"
def stop_process(process):
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        process.wait(timeout=5)
    else:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)


def is_pid_running(pid):
    if not pid:
        return False
    if os.name == "nt":
        flags = subprocess.CREATE_NO_WINDOW
        output = subprocess.check_output(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], text=True, errors="replace", creationflags=flags)
        return any(len(row) > 1 and row[1] == str(pid) for row in csv.reader(output.splitlines()))
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stop", action="store_true")
    args = parser.parse_args()
    RUNTIME.mkdir(parents=True, exist_ok=True)
    if args.stop:
        if not STATE.exists():
            print("Canvas is not running under the unified launcher.")
            return
        state = json.loads(STATE.read_text())
        STOP.touch()
        if is_pid_running(state.get("launcher")):
            for _ in range(100):
                if not STATE.exists():
                    print("Canvas services stopped.")
                    return
                time.sleep(.2)
        for pid in [state.get("launcher"), *(state.get("children") or [])]:
            if os.name == "nt" and pid:
                subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        STATE.unlink(missing_ok=True)
        STOP.unlink(missing_ok=True)
        print("Canvas services stopped.")
        return
    if STATE.exists():
        pid = json.loads(STATE.read_text())["launcher"]
        if is_pid_running(pid):
            raise SystemExit("Canvas is already running. Use python start.py --stop first.")
        STATE.unlink()
    for port in (3000, 3001):
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                raise SystemExit(f"Port {port} is occupied. Stop the existing canvas service first.")
    if not shutil.which("uv"):
        raise SystemExit("Install uv first: https://docs.astral.sh/uv/getting-started/installation/")
    package_manager = shutil.which("bun") or shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not package_manager:
        raise SystemExit("Install Bun or Node.js/npm first.")
    no_console = os.name == "nt" and not ctypes.windll.kernel32.GetConsoleWindow()
    setup_flags = {"creationflags": subprocess.CREATE_NO_WINDOW, "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL} if no_console else {}
    subprocess.run(["uv", "sync", "--project", str(ROOT / "backend"), "--frozen", "--no-dev", "--no-install-project"], check=True, **setup_flags)
    if not (ROOT / "web/node_modules").is_dir():
        subprocess.run([package_manager, "install"], cwd=ROOT / "web", check=True, **setup_flags)
    STOP.unlink(missing_ok=True)
    children = []
    try:
        if os.name == "nt":
            child_flags = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | (subprocess.CREATE_NO_WINDOW if no_console else 0), **(setup_flags if no_console else {})}
        else:
            child_flags = {"start_new_session": True}
        children.append(subprocess.Popen(["uv", "run", "--project", str(ROOT / "backend"), "--no-sync", "uvicorn", "main:app", "--app-dir", str(ROOT / "backend"), "--host", "127.0.0.1", "--port", "3001"], cwd=ROOT, **child_flags))
        for _ in range(100):
            if children[0].poll() is not None:
                raise RuntimeError("Python backend failed to start")
            try:
                with urlopen("http://127.0.0.1:3001/api/internal/health", timeout=1) as response:
                    if response.status == 200:
                        break
            except OSError:
                time.sleep(.2)
        else:
            raise RuntimeError("Python backend startup timed out")
        children.append(subprocess.Popen([package_manager, "run", "dev"], cwd=ROOT / "web", **child_flags))
        STATE.write_text(json.dumps({"launcher": os.getpid(), "children": [process.pid for process in children]}))
        print("Canvas: http://localhost:3000 | Ctrl+C to stop all services", flush=True)
        while not STOP.exists():
            if any(process.poll() is not None for process in children):
                raise RuntimeError("A canvas service exited; stopping the remaining services")
            time.sleep(.3)
    except KeyboardInterrupt:
        pass
    finally:
        for process in reversed(children):
            stop_process(process)
        STATE.unlink(missing_ok=True)
        STOP.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
