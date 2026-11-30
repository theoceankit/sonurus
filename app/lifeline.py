"""The backend ends when the app that started it is gone.

Electron starts the backend with stdin a pipe it holds and never writes to
(SONORUS_LIFELINE=stdin). The pipe reaches EOF only when the app's process
is gone, however it ended: a quit, a crash, SIGKILL. The backend then shuts
down as on SIGTERM, and exits hard if that shutdown hangs. A backend started
by hand does not read its stdin.
"""
import os
import signal
import threading
import time

# How long the usual shutdown may take before the process exits regardless.
GRACE_SECONDS = 10


def request_shutdown(grace=GRACE_SECONDS, raise_signal=signal.raise_signal, sleep=time.sleep, hard_exit=os._exit):
    """The usual shutdown (uvicorn's SIGTERM handler), then a hard exit if the
    process is still there after grace seconds."""
    raise_signal(signal.SIGTERM)
    sleep(grace)
    hard_exit(1)


def watch_lifeline(stream, on_gone=request_shutdown) -> threading.Thread:
    """Reads stream until EOF in a daemon thread, then calls on_gone."""

    def watch():
        try:
            while stream.read(4096):
                pass  # the app never writes; anything read is ignored
        except (OSError, ValueError):
            pass
        on_gone()

    thread = threading.Thread(target=watch, name="lifeline", daemon=True)
    thread.start()
    return thread
