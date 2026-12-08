"""The light pass of a live recording: rough text while it is recorded.

A small Whisper model (faster-whisper, int8, two threads) runs on the CPU in a
child process of its own, so a busy or missing GPU changes nothing, a crash
leaves the recording as it was, and stopping it frees its memory at once. The
full transcription of the queue runs after the recording as always; this text
only fills the wait.

The parent (LiveTranscription) reads the tracks as they are written
(LiveMix, app/services/live_audio.py) about once a second and sends the mix
to the child. The child keeps the sound until a phrase ends (speech, then
END_SILENCE_SEC of no speech, by faster-whisper's own VAD) or the sound runs
to MAX_PHRASE_SEC without a pause, then transcribes it. Times are the
recording's own.

The child is never let fall further behind than MAX_LAG_SEC: the parent drops
the sound in between and goes on from now, and a fragment marked `skipped`
says where text is missing.

States (reported through on_state): starting (the model loads), on, failed
(with the reason). A failure never reaches the recording.

Messages, parent → child (a Queue: the parent never waits on a busy child):
    ("audio", start, int16 bytes at 16 kHz)  — sound from `start` seconds on
    ("skip", to)                              — nothing before `to` any more
    ("flush",)                                — the recording ends: finish all
child → parent (a Pipe):
    ("ready",)  ("text", [{start, end, text}])  ("at", seconds)
    ("language", code)  ("flushed",)  ("error", message)
"""
import multiprocessing
import os
import threading
import time

import numpy as np

from app.logger import get_logger
from app.services.live_audio import RATE, LiveMix

log = get_logger("LiveTranscription")

# A phrase ends after this much of no speech.
END_SILENCE_SEC = 0.4
# Transcribed by then even if nobody paused.
MAX_PHRASE_SEC = 6.0
# Sound with no speech in it is dropped once it is this long; the end is kept,
# a word may be starting there.
KEEP_SILENCE_SEC = 1.0
# Never further behind the recording than this.
MAX_LAG_SEC = 60.0
# How often the parent reads the tracks.
POLL_SEC = 1.0
CPU_THREADS = 2
FLUSH_TIMEOUT_SEC = 10.0

FAILED_TO_START = "Live transcription could not start: {}"
STOPPED = "Live transcription stopped: {}"


def next_cut(speech: list[tuple[int, int]], length: int, final: bool = False) -> tuple[int, bool]:
    """Where to cut the sound in hand for transcription, from its VAD
    (speech as [(start, end)] in samples, in order) and its length in samples.
    Returns (cut, speech_before_cut): cut 0 means wait for more sound. With
    `final` everything is taken."""
    if final:
        return length, bool(speech)
    if not speech:
        # No speech: keep only the end, where a word may begin.
        keep = int(KEEP_SILENCE_SEC * RATE)
        return (length - keep, False) if length > keep else (0, False)
    silence = int(END_SILENCE_SEC * RATE)
    # A phrase has ended where no speech follows it for `silence`.
    nexts = [start for start, _ in speech[1:]] + [length]
    ended = [(end, after) for (_, end), after in zip(speech, nexts) if after - end >= silence]
    if ended:
        end, after = ended[-1]
        # Halfway into the silence after the last phrase that ended.
        return end + (after - end) // 2 if after < length else end + silence // 2, True
    if length >= int(MAX_PHRASE_SEC * RATE):
        # Nobody paused: cut at the widest gap inside, or take it all.
        gaps = [(speech[i + 1][0] - speech[i][1], speech[i][1]) for i in range(len(speech) - 1)]
        if gaps:
            width, at = max(gaps)
            if width > 0:
                return at + width // 2, True
        return length, True
    return 0, False


# ── The child ────────────────────────────────────────────────────────────────

def _live_worker(args: dict, conn) -> None:
    """Child-process entry point: loads the model, then transcribes the sound
    the parent sends until it is told to flush."""
    os.environ["HF_HUB_OFFLINE"] = "1"
    # The CPU only: hidden before anything that could reach CUDA loads.
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    audio = args["audio"]
    try:
        if os.getenv("VERBOSE", "false").lower() != "true":
            from app.warnings import suppress_ml_noise
            suppress_ml_noise("startup")
        import app
        app.disable_onnxruntime_telemetry()
        from faster_whisper import WhisperModel
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        model = WhisperModel(args["model"], device="cpu", compute_type="int8", cpu_threads=CPU_THREADS,
                             download_root=args["models_dir"], local_files_only=True)
    except BaseException as exc:
        conn.send(("error", FAILED_TO_START.format(_reason(exc))))
        return
    conn.send(("ready",))
    vad = VadOptions(min_silence_duration_ms=int(END_SILENCE_SEC * 500), speech_pad_ms=100)
    language = args.get("language")
    buffer = np.zeros(0, dtype=np.float32)
    start = 0.0

    def transcribe(samples: np.ndarray, at: float) -> None:
        nonlocal language
        segments, info = model.transcribe(samples, language=language, beam_size=1,
                                          condition_on_previous_text=False, vad_filter=True,
                                          vad_parameters=vad)
        fragments = [{"start": round(at + s.start, 2), "end": round(at + s.end, 2), "text": s.text.strip()}
                     for s in segments if s.text.strip()]
        if language is None and fragments:
            language = info.language
            conn.send(("language", language))
        if fragments:
            conn.send(("text", fragments))

    try:
        while True:
            messages = [audio.get()]
            while not audio.empty():
                try:
                    messages.append(audio.get_nowait())
                except Exception:
                    break
            final = False
            for message in messages:
                if message[0] == "audio":
                    _, at, data = message
                    samples = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768.0
                    expected = start + len(buffer) / RATE
                    if len(buffer) == 0 or abs(at - expected) > 0.05:
                        # A new stretch (the first, or after a skip): what was kept goes.
                        buffer, start = samples, at
                    else:
                        buffer = np.concatenate([buffer, samples])
                elif message[0] == "skip":
                    buffer, start = np.zeros(0, dtype=np.float32), message[1]
                elif message[0] == "flush":
                    final = True
            while len(buffer):
                speech = [(s["start"], s["end"]) for s in get_speech_timestamps(buffer, vad)]
                cut, has_speech = next_cut(speech, len(buffer), final)
                if cut <= 0:
                    break
                if has_speech:
                    transcribe(buffer[:cut], start)
                start += cut / RATE
                buffer = buffer[cut:]
                conn.send(("at", start))
                if final:
                    break
            if final:
                conn.send(("flushed",))
                return
    except BaseException as exc:
        conn.send(("error", STOPPED.format(_reason(exc))))


def _reason(exc: BaseException) -> str:
    text = str(exc).strip() or type(exc).__name__
    if isinstance(exc, MemoryError) or "out of memory" in text.lower():
        return "not enough memory"
    return text


# ── The parent ───────────────────────────────────────────────────────────────

class LiveTranscription:
    """One recording's light pass. start() spawns the child and a thread that
    feeds it; set_tracks() follows the captures; finish() + result() end it
    with the text; discard() ends it with nothing.

    on_text(fragments) gets new text as it comes; on_state(state) each change
    of {"state": starting|on|failed, "error": str|None}. Both are called from
    the feeding thread."""

    def __init__(self, model: str, language: str | None, models_dir: str, on_text, on_state,
                 worker=_live_worker, clock=time.time, poll: float = POLL_SEC,
                 max_lag: float = MAX_LAG_SEC):
        self._args = {"model": model, "language": language, "models_dir": models_dir}
        self._on_text, self._on_state = on_text, on_state
        self._worker, self._clock, self._poll, self._max_lag = worker, clock, poll, max_lag
        self._lock = threading.Lock()
        self._mix = LiveMix()
        self._origin = 0.0  # the recording's start, by the clock
        self._tracks: dict[str, float] | None = None  # set_tracks() not taken yet
        self.fragments: list[dict] = []
        self.language: str | None = language
        self.state = {"state": "starting", "error": None}
        self._at = 0.0  # how far the child has got, on the recording's time line
        self._stop = threading.Event()
        self._finishing = False
        self._flushed = threading.Event()
        self._thread: threading.Thread | None = None
        self._proc = None
        self._eof = False

    def start(self, origin: float, tracks: dict[str, float]) -> None:
        """origin: when the recording started, by the clock; tracks: the files
        written now, each with when its capture started, by the clock."""
        from app.services.pipeline_process import _child_main
        self._origin = origin
        self.set_tracks(tracks)
        ctx = multiprocessing.get_context("spawn")
        self._audio = ctx.Queue()
        self._recv, send = ctx.Pipe(duplex=False)
        life_recv, self._life = ctx.Pipe(duplex=False)
        self._proc = ctx.Process(target=_child_main, args=(self._worker, {**self._args, "audio": self._audio},
                                                           send, life_recv), daemon=True)
        self._proc.start()
        send.close()
        life_recv.close()
        self._thread = threading.Thread(target=self._run, name="live-transcription", daemon=True)
        self._thread.start()

    def set_tracks(self, tracks: dict[str, float]) -> None:
        """The files the captures write now, each with when its capture
        started, by the clock."""
        with self._lock:
            self._tracks = {path: started - self._origin for path, started in tracks.items()}

    def finish(self) -> None:
        """The recording ends: everything written so far goes to the child,
        which transcribes what it holds. Call before the tracks are removed."""
        with self._lock:
            self._finishing = True
        if self._thread is not None:
            self._stop.set()
            self._thread.join()
        if self.state["state"] == "failed" or self._proc is None:
            self._flushed.set()
            return
        self._feed(final=True)
        self._audio.put(("flush",))

    def result(self, timeout: float = FLUSH_TIMEOUT_SEC) -> list[dict]:
        """The whole text, once the child has finished (or `timeout` has
        passed); the child is let go."""
        deadline = time.monotonic() + timeout
        while not self._flushed.is_set() and time.monotonic() < deadline:
            if not self._receive(min(0.1, max(0.0, deadline - time.monotonic()))):
                if self._proc is None or not self._proc.is_alive():
                    break
        self.discard()
        return list(self.fragments)

    def discard(self) -> None:
        """Let the child go, whatever it was doing."""
        self._stop.set()
        if self._thread is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout=5)
        proc, self._proc = self._proc, None
        if proc is not None:
            if proc.is_alive():
                proc.terminate()
                proc.join(timeout=5)
                if proc.is_alive():
                    proc.kill()
                    proc.join()
            self._life.close()
            self._recv.close()
            self._audio.cancel_join_thread()
            self._audio.close()

    # ── Internals ───────────────────────────────────────────────────────────

    def _run(self) -> None:
        while not self._stop.is_set():
            self._receive(0)
            if self.state["state"] == "failed":
                return
            if self._proc is not None and not self._proc.is_alive() and (self._eof or not self._recv.poll()):
                self._fail(STOPPED.format("it ended unexpectedly"))
                return
            self._feed()
            self._stop.wait(self._poll)

    def _feed(self, final: bool = False) -> None:
        with self._lock:
            tracks, self._tracks = self._tracks, None
        if tracks is not None:
            self._mix.set_tracks(tracks)
        if final:
            self._mix.set_tracks({})
        now = self._clock() - self._origin
        if self.state["state"] == "on" and now - self._at > self._max_lag:
            # Fallen behind: go on from now, and say where text is missing.
            to = now - 1.0
            self._audio.put(("skip", to))
            self._mix.skip_to(to)
            self._add([{"start": round(self._at, 2), "end": round(to, 2), "text": "", "skipped": True}])
            self._at = to
        start, samples = self._mix.read(now)
        if len(samples):
            self._audio.put(("audio", start, (samples * 32767).astype("<i2").tobytes()))

    def _receive(self, timeout: float) -> bool:
        """Takes the child's messages; whether there was any."""
        got = False
        try:
            while self._recv.poll(timeout):
                timeout = 0
                message = self._recv.recv()
                got = True
                kind = message[0]
                if kind == "ready":
                    self._set_state("on")
                elif kind == "text":
                    self._add(message[1])
                elif kind == "at":
                    self._at = max(self._at, message[1])
                elif kind == "language":
                    self.language = message[1]
                elif kind == "flushed":
                    self._flushed.set()
                elif kind == "error":
                    self._fail(message[1])
        except (EOFError, OSError):
            self._eof = True  # the child is gone; its end reads as readable
        return got

    def _add(self, fragments: list[dict]) -> None:
        self.fragments.extend(fragments)
        self._on_text(fragments)

    def _fail(self, error: str) -> None:
        log.warning(error)
        self._flushed.set()
        self._set_state("failed", error)

    def _set_state(self, state: str, error: str | None = None) -> None:
        if self.state["state"] == state:
            return
        self.state = {"state": state, "error": error}
        self._on_state(dict(self.state))
