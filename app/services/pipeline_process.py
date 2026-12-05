"""Runs the transcription pipeline in a child process.

A thread cannot be stopped from outside: a cancelled job used to run until
the next progress checkpoint, and "Transcribing audio…" (Whisper, alignment
and diarization in one call) can take minutes. A child process is stopped at
once, on any step, and its GPU memory is freed when it exits.

The child only computes: it loads the models, runs the pipeline up to the
voices of its speakers and sends that analysis back. It never reads speaker
memory: the backend resolves speakers once the child is done, against memory
as it is then, and saves and commits them, so a stopped job never leaves
anything in the database.

Messages from the child (over a Pipe):
    ("progress", step)    — a step starts (job_steps)
    ("share", 0…1)        — how much of the step is done; sent when it moved
        by a percent or more
    ("text", [{start, end, text}])  — Whisper's text of a chunk, as it comes
    ("done", analysis)    — TranscriptionController.analyse()
    ("failed", error_code, message, language)  — a failure with a code
        (app.services.job_errors), raised here as JobFailed
    ("error", exception_type_name, message)    — any other failure
"""
import multiprocessing
import os
import signal
import threading

# ML modules (torch, whisperx, …) are imported inside the functions: the
# spawned child imports this module first, and warnings must be silenced
# before those libraries load.

# Tests patch create_controller in the backend process, which only works
# in-process, so conftest turns this off.
RUN_PIPELINE_IN_SUBPROCESS = True

_POLL_INTERVAL = 0.2  # seconds between cancel checks while the child is silent
_SHARE_STEP = 0.01    # the child sends a share when it moved by this much


class PipelineCancelled(Exception):
    pass


class PipelineInterrupted(PipelineCancelled):
    """The child was stopped from outside the backend: SIGTERM, SIGINT or
    SIGHUP (session logout, system shutdown, a task manager)."""


# Deaths that mean "someone stopped it", unlike e.g. the OOM killer's SIGKILL.
_INTERRUPT_EXIT_CODES = {-s for s in (getattr(signal, n, None) for n in ("SIGTERM", "SIGINT", "SIGHUP")) if s}


def _pipeline_worker(args: dict, conn) -> None:
    """Child-process entry point."""
    # Models come from the local cache only: a missing one is an error, never
    # a download in the middle of a job (downloads run from Settings). Set
    # before the ML libraries are imported — huggingface_hub reads it then.
    os.environ["HF_HUB_OFFLINE"] = "1"
    device = args.get("device")
    if device == "cpu":
        # The user turned the GPU off: hidden before PyTorch loads, the child
        # takes no GPU memory, and app.config agrees that this is a CPU job.
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
    try:
        quiet = os.getenv("VERBOSE", "false").lower() != "true"
        if quiet:
            from app.warnings import suppress_ml_noise
            suppress_ml_noise("startup")
        import app
        app.disable_onnxruntime_telemetry()
        # torch.hub ignores HF_HUB_OFFLINE: refuse its downloads as well.
        from app import offline
        offline.refuse_torch_hub_downloads()
        # Sentence data for alignment ships with the app: never ~/nltk_data,
        # never a download.
        from app import nltk_data
        nltk_data.use_bundled_nltk_data()
        from app.services import service_factory
        if quiet:
            # Again once the ML libraries are loaded: Lightning resets its
            # logger levels on import.
            suppress_ml_noise("thread")
        controller, _ = service_factory.create_controller(
            db_path=args["db_path"], whisper_model=args["whisper_model"], diarize=args["diarize"],
            **({"device": device} if device else {}))
        on_progress = _ChildProgress(conn)
        if args.get("segments") is not None:
            # A finished recording's own text, aligned again for its speakers.
            analysis = controller.analyse_segments(args["audio_path"], args["segments"], args["language"],
                                                   on_progress=on_progress)
        else:
            analysis = controller.analyse(args["audio_path"], on_progress=on_progress,
                                          language=args["language"], diarize=args["diarize"])
        conn.send(("done", analysis))
    except BaseException as exc:
        # job_errors imports nothing heavy: the ML imports above are what may
        # have failed.
        from app.services.job_errors import job_error_code
        coded = job_error_code(exc)
        if coded is not None:
            conn.send(("failed", coded[0], str(exc), coded[1]))
        else:
            conn.send(("error", type(exc).__name__, str(exc)))


class _ChildProgress:
    """on_progress of the controller in the child: each step, share and piece
    of text goes to the backend. Shares are sent by the percent: alignment
    reports one per segment, thousands on a long recording."""

    def __init__(self, conn):
        self._conn = conn
        self._sent = None

    def __call__(self, step: str) -> None:
        self._sent = None
        self._conn.send(("progress", step))

    def share(self, value: float) -> None:
        if self._sent is None or value >= 1 or value - self._sent >= _SHARE_STEP:
            self._sent = value
            self._conn.send(("share", value))

    def text(self, fragments: list[dict]) -> None:
        self._conn.send(("text", fragments))


def _child_main(worker, args: dict, conn, lifeline) -> None:
    """Child-process bootstrap: its lifetime belongs to the backend.

    Signals sent to the backend's process group (Ctrl+C in a terminal, a
    group SIGTERM) must not kill the child on their own: the backend's
    shutdown stops it and puts the job back into the queue, while a child
    dying first would look like a failed job. And if the backend dies
    without stopping it (SIGKILL, crash), the lifeline pipe closes and the
    child exits instead of holding the GPU until the job ends.
    """
    if os.name == "posix":
        try:
            os.setsid()
        except OSError:
            pass
    signal.signal(signal.SIGINT, signal.SIG_IGN)

    def watch_backend():
        try:
            lifeline.recv()  # the backend never sends: returns only on EOF
        except (EOFError, OSError):
            pass
        os._exit(1)

    threading.Thread(target=watch_backend, daemon=True).start()
    worker(args, conn)


def _stop(proc) -> None:
    proc.terminate()
    proc.join(timeout=5)
    if proc.is_alive():
        proc.kill()
        proc.join()


def run_pipeline_process(args: dict, on_progress, cancel_event, worker=_pipeline_worker):
    """Run the pipeline in a child process and return its analysis
    (TranscriptionController.analyse()). on_progress(step) gets each step; if
    it has share(value) and text(fragments), those get the child's shares and
    text as they come.

    args: audio_path, whisper_model (None: no Whisper), language, diarize,
    segments (a finished recording's text to align again, or None), db_path. Raises PipelineCancelled as soon as cancel_event is set,
    JobFailed for the child's failures with a code (job_errors), RuntimeError
    for its other errors, and
    PipelineInterrupted if the child was stopped from outside. The child
    never outlives this call.
    """
    if cancel_event.is_set():
        raise PipelineCancelled()

    ctx = multiprocessing.get_context("spawn")
    recv_conn, send_conn = ctx.Pipe(duplex=False)
    life_recv, life_send = ctx.Pipe(duplex=False)
    proc = ctx.Process(target=_child_main, args=(worker, args, send_conn, life_recv), daemon=True)
    proc.start()
    send_conn.close()
    life_recv.close()
    result = None
    on_share = getattr(on_progress, "share", None)
    on_text = getattr(on_progress, "text", None)
    try:
        while result is None:
            if cancel_event.is_set():
                raise PipelineCancelled()
            if recv_conn.poll(_POLL_INTERVAL):
                try:
                    msg = recv_conn.recv()
                except EOFError:  # child died without reporting
                    break
                if msg[0] == "progress":
                    on_progress(msg[1])
                elif msg[0] == "share":
                    if on_share is not None:
                        on_share(msg[1])
                elif msg[0] == "text":
                    if on_text is not None:
                        on_text(msg[1])
                else:
                    result = msg
            elif not proc.is_alive() and not recv_conn.poll():
                break
    finally:
        if result is not None:
            proc.join(timeout=5)  # finished: let it exit on its own
        if proc.is_alive():
            _stop(proc)
        else:
            proc.join()
        recv_conn.close()
        life_send.close()

    if result is None:
        if proc.exitcode in _INTERRUPT_EXIT_CODES:
            raise PipelineInterrupted()
        raise RuntimeError(f"Transcription process exited unexpectedly (code {proc.exitcode})")
    kind = result[0]
    if kind == "done":
        return result[1]
    if kind == "failed":
        from app.services.job_errors import JobFailed
        _, code, message, language = result
        raise JobFailed(code, message, language)
    raise RuntimeError(result[2] or result[1])
