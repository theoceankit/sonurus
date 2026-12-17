"""The API process starts without the ML libraries: transcription and voice
embeddings run in a child process (app/services/pipeline_process.py), and
importing torch, pyannote or scikit-learn would only make the app slower to
open. mcp is loaded only while the MCP server is switched on.

Each case runs in a fresh Python process: the stubs of tests/conftest.py and
modules other tests imported are not there."""
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

ML_MODULES = ["torch", "torchaudio", "pyannote", "lightning", "whisperx", "transformers", "sklearn"]

# huggingface_hub is no ML library: the API imports it for model downloads. CI
# installs only requirements-test.txt, which leaves it out, so the child gets a
# stand-in for it there. The ML libraries get none, as they must stay unloaded.
SCRIPT = """
import importlib.util, json, sys
from unittest.mock import MagicMock
if importlib.util.find_spec("huggingface_hub") is None:
    for name in ("huggingface_hub", "huggingface_hub.constants", "huggingface_hub.file_download"):
        sys.modules[name] = MagicMock()
from fastapi.testclient import TestClient
from app.api.main import app
with TestClient(app) as client:
    assert client.get("/health").status_code == 200
    mcp = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}},
        headers={"Accept": "application/json, text/event-stream", "Host": "127.0.0.1:8000"}).status_code
watched = %r
print(json.dumps({"loaded": sorted(m for m in watched if m in sys.modules), "mcp_status": mcp}))
"""


def _start(tmp_path, mcp_enabled=False):
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    if mcp_enabled:
        from app.db.migrations import ensure_schema
        db = data_dir / "speaker_memory.db"
        ensure_schema(str(db))
        with sqlite3.connect(db) as conn:
            conn.execute("INSERT INTO app_settings (key, value) VALUES ('mcp_enabled', '1')")
    env = {k: v for k, v in os.environ.items() if k not in ("DB_PATH", "PYTHONPATH")}
    env.update(SONORUS_DATA_DIR=str(data_dir), SONORUS_MIC_WATCH="0", PYTHONPATH=str(ROOT))
    script = SCRIPT % (ML_MODULES + ["mcp"])
    result = subprocess.run([sys.executable, "-c", script], cwd=tmp_path, env=env,
                            capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-3000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_the_api_starts_without_ml_libraries_or_mcp(tmp_path):
    started = _start(tmp_path)
    assert started["loaded"] == []
    assert started["mcp_status"] == 404


def test_with_mcp_switched_on_only_mcp_is_loaded(tmp_path):
    started = _start(tmp_path, mcp_enabled=True)
    assert started["loaded"] == ["mcp"]
    assert started["mcp_status"] == 200


def test_the_device_is_worked_out_in_the_background_after_start_up(monkeypatch):
    import app.config as config
    from app.api.main import DEVICE_WARMUP_DELAY_S, warm_up_device
    monkeypatch.delitem(vars(config), "DEVICE", raising=False)
    monkeypatch.setattr(config, "_device", lambda: "cpu")
    warm_up_device(0.0).join(5)
    assert vars(config)["DEVICE"] == "cpu"
    # Late enough that the window's first requests do not wait for torch.
    assert DEVICE_WARMUP_DELAY_S >= 1.0
