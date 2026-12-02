"""MagicMock stand-ins for the ML packages, for a process that has none of them
installed (CI installs only requirements-test.txt). A package that is
importable is left alone and the real one is used. Imports no app code.

Used by conftest.py in the test process and by backend_launcher.py in a
backend started as a child process.
"""
import importlib.util
import sys
from unittest.mock import MagicMock

_STUBBED = [
    "torchaudio",
    "whisperx",
    "faster_whisper",
    "ctranslate2",
    "pyannote",
    "pyannote.audio",
    "pyannote.core",
    "pyannote.database",
    "pyannote.metrics",
    "pyannote.pipeline",
    "transformers",
    "pytorch_lightning",
    "pytorch_metric_learning",
    "onnxruntime",
    "huggingface_hub",
]


def install_ml_stubs() -> None:
    if importlib.util.find_spec("torch") is not None:
        return

    # torch.Tensor must be a real class — scipy's array-API compat layer calls
    # issubclass(x, torch.Tensor) during import, which fails on a MagicMock.
    class _FakeTensor:
        pass

    torch = MagicMock()
    torch.Tensor = _FakeTensor
    torch.cuda.is_available.return_value = False
    sys.modules["torch"] = torch
    sys.modules["torch.cuda"] = torch.cuda
    sys.modules["torch.nn"] = MagicMock()
    sys.modules["torch.nn.functional"] = MagicMock()
    for name in _STUBBED:
        sys.modules[name] = MagicMock()
    # whisperx.diarize is a submodule that the app imports by name; the stub's
    # attribute must be what that import returns, as it is for the real package.
    sys.modules["whisperx.diarize"] = sys.modules["whisperx"].diarize
