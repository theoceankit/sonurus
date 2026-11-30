"""The backend process ends when it is told to, whatever its clients hold open.

A real backend runs in a child process with the arguments the app starts it
with (electron/backend-args.json), on a temporary data directory and a port of
its own. An MCP client that keeps a stream open (subscriptions/listen) used to
hold the backend in "Waiting for connections to close" forever after SIGTERM:
uvicorn waits for connections before the app's shutdown, and only the app's
shutdown closes the MCP streams.
"""
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = Path(__file__).resolve().parent / "backend_launcher.py"

pytestmark = pytest.mark.skipif(os.name != "posix", reason="signals and pipes of a POSIX process")

LISTEN_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
    "MCP-Protocol-Version": "2026-07-28",
    "MCP-Method": "subscriptions/listen",
}
LISTEN_BODY = {
    "jsonrpc": "2.0", "id": "listen-1", "method": "subscriptions/listen",
    "params": {
        "notifications": {"toolsListChanged": True},
        "_meta": {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"},
            "io.modelcontextprotocol/clientCapabilities": {},
        },
    },
}


def app_args(port: int) -> list[str]:
    """The uvicorn arguments the app starts its backend with, on another port."""
    args = json.loads((ROOT / "electron" / "backend-args.json").read_text())["uvicorn"]
    assert args[:2] == ["-m", "uvicorn"]
    args = args[2:]
    args[args.index("--port") + 1] = str(port)
    return args


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Backend:
    def __init__(self, tmp_path: Path, env: dict | None = None):
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.log_path = tmp_path / "backend.log"
        data = tmp_path / "data"
        data.mkdir()
        self.log = open(self.log_path, "wb")
        self.proc = subprocess.Popen(
            [sys.executable, str(LAUNCHER), *app_args(self.port)],
            cwd=ROOT,
            env={**os.environ, "SONORUS_DATA_DIR": str(data), "SONORUS_MIC_WATCH": "0",
                 "PYTHONUNBUFFERED": "1", **(env or {})},
            stdin=subprocess.PIPE, stdout=self.log, stderr=subprocess.STDOUT,
        )

    def wait_ready(self, timeout: float = 60) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                pytest.fail(f"backend exited during start-up:\n{self.output()}")
            try:
                if httpx.get(f"{self.base}/health", timeout=1).status_code == 200:
                    return
            except httpx.HTTPError:
                pass
            time.sleep(0.2)
        pytest.fail(f"backend did not start:\n{self.output()}")

    def exited_within(self, seconds: float) -> bool:
        try:
            self.proc.wait(timeout=seconds)
            return True
        except subprocess.TimeoutExpired:
            return False

    def output(self) -> str:
        self.log.flush()
        return self.log_path.read_text(errors="replace")

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()
        if self.proc.stdin:
            self.proc.stdin.close()
        self.log.close()


@pytest.fixture
def backend(tmp_path):
    started = []

    def start(**env):
        b = Backend(tmp_path, env)
        started.append(b)
        b.wait_ready()
        return b

    yield start
    for b in started:
        b.stop()


def open_listen_stream(base: str) -> threading.Event:
    """An MCP client holding subscriptions/listen open until the server ends it.
    → set once the server acknowledged the subscription."""
    httpx.put(f"{base}/integrations/mcp", json={"enabled": True}).raise_for_status()
    acknowledged = threading.Event()

    def hold():
        try:
            with httpx.stream("POST", f"{base}/mcp", headers=LISTEN_HEADERS, json=LISTEN_BODY, timeout=None) as r:
                for chunk in r.iter_bytes():
                    if b"subscriptions/acknowledged" in chunk:
                        acknowledged.set()
        except httpx.HTTPError:
            pass

    threading.Thread(target=hold, daemon=True).start()
    assert acknowledged.wait(10), "the MCP stream was not acknowledged"
    return acknowledged


def test_the_app_arguments_bound_the_graceful_shutdown():
    args = app_args(8000)
    assert args[args.index("--timeout-graceful-shutdown") + 1] == "5"


def test_sigterm_ends_the_backend_while_an_mcp_stream_is_open(backend):
    b = backend()
    open_listen_stream(b.base)

    b.proc.send_signal(signal.SIGTERM)

    assert b.exited_within(10), f"backend still running 10 s after SIGTERM:\n{b.output()}"
    # The app's own shutdown ran too (queue, live recording, models).
    assert "Application shutdown complete" in b.output()


def test_a_backend_started_by_the_app_ends_when_the_app_is_gone(backend):
    b = backend(SONORUS_LIFELINE="stdin")
    open_listen_stream(b.base)

    b.proc.stdin.close()  # what happens to the pipe when the app crashes or is killed

    assert b.exited_within(10), f"backend still running 10 s after its app was gone:\n{b.output()}"
    assert "Application shutdown complete" in b.output()


def test_a_backend_started_by_hand_does_not_watch_its_stdin(backend):
    b = backend()

    b.proc.stdin.close()

    assert not b.exited_within(1.5)
