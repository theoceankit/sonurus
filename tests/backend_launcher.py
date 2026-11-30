"""Starts the real backend in a child process, as `python -m uvicorn <args>`,
for tests of how the process ends. The ML packages are stubbed when they are
not installed (tests/ml_stubs.py): the conftest stubs exist only in the test
process.

    python tests/backend_launcher.py app.api.main:app --host 127.0.0.1 --port 8123 ...
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ml_stubs import install_ml_stubs  # noqa: E402

install_ml_stubs()

from uvicorn.main import main  # noqa: E402

main(args=sys.argv[1:], prog_name="uvicorn")
