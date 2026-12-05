"""Stand-ins for the transcription pipeline worker, run in a spawned child process.

The child re-imports the module that defines the worker, so this module must
not import app code: in CI the ML libraries (torch, whisperx, …) are not
installed, and the conftest stubs exist only in the parent process.

Messages follow the protocol of app.services.pipeline_process.
"""


def ok_worker(args, conn):
    conn.send(("progress", "Transcribing audio…"))
    conn.send(("progress", "Identifying speakers…"))
    conn.send(("done", {"audio_path": args["audio_path"], "segments": [1, 2, 3]}))


def slow_worker(args, conn):
    """Reports one step, then never finishes on its own."""
    import time
    conn.send(("progress", "Transcribing audio…"))
    time.sleep(60)


def pid_worker(args, conn):
    """Reports its pid, then never finishes on its own."""
    import os
    import time
    conn.send(("progress", f"pid {os.getpid()}"))
    time.sleep(60)


def failing_worker(args, conn):
    conn.send(("error", "KeyError", "'segments'"))


def alignment_missing_worker(args, conn):
    conn.send(("failed", "alignment_model_missing", 'Alignment model for language "de" is not installed.', "de"))


def out_of_memory_worker(args, conn):
    conn.send(("failed", "out_of_memory", "CUDA out of memory. Tried to allocate 2.00 GiB", None))


def crashing_worker(args, conn):
    import os
    conn.send(("progress", "Transcribing audio…"))
    os._exit(3)  # dies without reporting, e.g. killed by the OOM killer


def run_and_report(report):
    """Middle process for the parent-death test: runs pid_worker through
    run_pipeline_process and reports the grandchild's pid, then blocks.
    Imports app.services.pipeline_process, which loads no ML libraries."""
    import threading
    from app.services.pipeline_process import run_pipeline_process
    run_pipeline_process({}, lambda step: report.put(int(step.split()[1])), threading.Event(),
                         worker=pid_worker)


def terminated_worker(args, conn):
    """Killed by SIGTERM from outside (session logout, system shutdown)."""
    import os
    import signal
    conn.send(("progress", "Transcribing audio…"))
    os.kill(os.getpid(), signal.SIGTERM)


def env_worker(names, conn):
    """Sends back the given environment variables as the child sees them."""
    import os
    conn.send({name: os.environ.get(name) for name in names})


def analysis_worker(args, conn):
    """Sends what a real child sends: the analysis of one sentence of one
    diarization speaker, whose voice is (1, 0, 0). Speakers are not resolved
    here: the backend does it once the child is done."""
    import numpy as np
    voice = np.array([1.0, 0.0, 0.0], dtype=np.float32)
    conn.send(("progress", "Transcribing audio…"))
    conn.send(("progress", "Identifying speakers…"))
    conn.send(("done", {
        "result": {"segments": [{"start": 0.0, "end": 1.0, "text": "hi", "speaker": "SPEAKER_00"}],
                   "language": "en"},
        "voices": {"SPEAKER_00": voice},
        "turns": [{"start": 0.0, "end": 1.0, "speaker": "SPEAKER_00", "embedding": voice}],
    }))


def progress_worker(args, conn):
    """Steps, shares and text, as a real child sends them while it works."""
    conn.send(("progress", "Transcribing audio…"))
    conn.send(("text", [{"start": 0.0, "end": 24.3, "text": "Hello there."}]))
    conn.send(("share", 0.5))
    conn.send(("share", 1.0))
    conn.send(("progress", "Aligning words…"))
    conn.send(("done", {"segments": []}))
