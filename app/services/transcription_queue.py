"""The transcription queue: one worker thread running persisted jobs in order.

The queue as a whole is running or paused. Pausing interrupts the running
job, which runs again from the start when the queue resumes (no partial
progress is kept). A backend that starts with jobs waiting comes up paused,
so left-over work does not take the machine by itself; with nothing waiting
it comes up running in auto mode.

Start mode (stored):
- auto   — a running queue waits for new jobs when it runs out of them;
- manual — it pauses itself when nothing is left to run.

A live recording pauses the queue; when it stops, the queue resumes only in
auto mode and only if the recording was what paused it. The recording itself
(LiveRecordingService) is shown in the snapshot ("recording": its phase,
title, start time and sources, or null), and its events go out with the
queue's, so a window that opens mid-recording learns of it from WS /ws/queue.

A restart of the backend by the app (GPU acceleration applied or removed) is
prepared with prepare_restart(): no new job starts from then on, and once
nothing runs the queue notes whether it was running, so the restarted backend
picks up where it left off instead of coming up paused. The app asks again
while it waits; a preparation nobody renewed for RESTART_LEASE seconds (the
restart failed, the window was closed) lapses, and cancel_restart() drops it
at once (nothing left to apply). Either way the queue goes on and the note
is cleared.

A failed job moves to the end of the queue and is skipped until retried.
A finished job leaves the queue — it is a transcript now.

A job over a finished recording (transcribe it again, identify its speakers)
names it by transcript_id; a recording has one such job at most. Its audio
belongs to the recording: deleting the job leaves the file.

The pipeline itself is `run_job(job, on_progress, cancel_event) -> transcript
id`; it raises PipelineCancelled once cancel_event is set. on_progress is a
reporter: called with each step, it also takes the share of the step done,
Whisper's text and the job's device (_Reporter). The snapshot carries the
running job's progress (share done, time run, time left: job_progress); its
text goes out as text_fragments events, whole to a window that connects and
then a chunk at a time. Neither is stored: a job that runs again starts over.
The live recording's light pass sends its text the same way (owner
{recording: true}, recording_text()); the recording hands it to its job,
which keeps it (JobStore.live_text).
The steps' times of a finished job are (JobStore.record_step_times), to weigh
the steps of the next.
"""
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from app.logger import get_logger
from app.services.audio_store import discard_owned_audio
from app.services.job_progress import (
    DEFAULT_WEIGHTS, TIMED_STEPS, JobProgress, default_weights, expected_seconds, weights_from_history,
)
from app.services.job_steps import KEYS, steps_of
from app.services.job_store import JobStore
from app.services.job_errors import job_error_code
from app.services.pipeline_process import PipelineCancelled, PipelineInterrupted

log = get_logger("TranscriptionQueue")

START_MODES = ("auto", "manual")
# A restart prepared longer ago than this was not a restart (the app quit
# instead): the next start is an ordinary one.
RESUME_AFTER_RESTART_WINDOW = 300  # seconds
# A prepared restart lapses unless the app asks again within this time; it
# asks every few seconds while it waits.
RESTART_LEASE = 30  # seconds
_EDITABLE = {"title", "whisper_model", "language", "diarize"}
# A share of a step moves the snapshot at most this often; a new step at once.
SHARE_PUBLISH_INTERVAL = 0.5  # seconds


class JobNotFound(Exception):
    pass


class JobRunning(Exception):
    pass


class JobNotFailed(Exception):
    pass


class QueueBusy(Exception):
    pass


class TranscriptBusy(Exception):
    """The recording already has a job (to transcribe it again or identify its speakers)."""


class TranscriptionQueue:
    def __init__(self, store: JobStore, run_job, recordings_dir: str | Path, clock=time.monotonic):
        self._store = store
        self._clock = clock
        self._run_job = run_job
        self._recordings_dir = recordings_dir
        store.reset_running()  # interrupted by a restart: run again

        self._cond = threading.Condition()
        self._start_mode = store.get_setting("start_mode", "auto")
        # Failed jobs don't count: they wait for Retry anyway.
        left_over = any(j["status"] == "waiting" for j in store.list())
        self._paused = left_over or self._start_mode == "manual"
        if self._resume_after_restart():
            self._paused = False
        self._paused_by_recording = False
        self._recording: dict | None = None
        # The live recording's text so far (its light pass), until it ends.
        self._recording_text: list[dict] = []
        self._running_id: str | None = None
        self._step: str | None = None
        self._progress: JobProgress | None = None
        self._device: str | None = None
        self._audio_seconds: float | None = None
        self._shared_at = 0.0
        self._cancel: threading.Event | None = None
        self._deleting: set[str] = set()
        self._delete_results: dict[str, bool] = {}
        self._held = 0
        # time.monotonic() until which a prepared restart holds the queue.
        self._restart_until: float | None = None
        self._stopping = False
        self._thread: threading.Thread | None = None
        self._subscribers: list = []
        # Snapshots are built and delivered in one go, so a subscriber never
        # gets an older snapshot after a newer one.
        self._publish_lock = threading.RLock()

    # ── Worker ──────────────────────────────────────────────────────────────

    def start_worker(self) -> None:
        self._thread = threading.Thread(target=self._work, name="transcription-queue", daemon=True)
        self._thread.start()
        threading.Thread(target=self._tick, name="transcription-queue-tick", daemon=True).start()

    def _tick(self) -> None:
        """A step that reports no share (loading the models) fills by the clock:
        its snapshot goes out every SHARE_PUBLISH_INTERVAL meanwhile."""
        while True:
            with self._cond:
                if self._stopping:
                    return
                timed = self._progress is not None and self._progress.step in TIMED_STEPS
            if timed:
                self._publish()
            time.sleep(SHARE_PUBLISH_INTERVAL)

    def stop_worker(self, timeout: float = 10) -> None:
        """Stop the worker; a running job is interrupted and stays in the queue."""
        with self._cond:
            self._stopping = True
            if self._cancel is not None:
                self._cancel.set()
            self._cond.notify_all()
        if self._thread is not None:
            self._thread.join(timeout)

    def _work(self) -> None:
        while True:
            try:
                job, changed = self._take_next()
                if changed:
                    self._publish()
                if job is None:
                    if self._stopping:
                        return
                    continue
                self._run(job)
            except Exception:
                # The job store failed (a full disk, say). The worker stays;
                # the queue pauses rather than fail on every job in turn.
                log.exception("Transcription queue failed; the queue is paused")
                with self._cond:
                    self._paused = True
                    self._paused_by_recording = False
                try:
                    self._publish()
                except Exception:
                    pass

    def _take_next(self) -> tuple[dict | None, bool]:
        """Block until a job can start (→ job, True) or the queue state
        changed by itself (→ None, True) or the worker stops (→ None, False)."""
        with self._cond:
            while not self._stopping:
                timeout = None
                if self._restart_until is not None:
                    timeout = self._restart_until - time.monotonic()
                    if timeout <= 0:
                        log.warning("Prepared restart did not happen: the queue goes on")
                        self._drop_restart()
                        timeout = None
                if not self._paused and not self._held and self._restart_until is None:
                    job = next((j for j in self._store.list() if j["status"] == "waiting"), None)
                    if job is not None:
                        self._store.update(job["id"], status="running")
                        self._running_id = job["id"]
                        self._step = None
                        self._device = self._audio_seconds = None
                        self._progress = JobProgress(steps_of(job.get("kind", "transcribe"), job.get("diarize", True)),
                                                     DEFAULT_WEIGHTS, now=self._clock())
                        self._cancel = threading.Event()
                        return job, True
                    if self._start_mode == "manual":
                        self._paused = True  # ran out of jobs
                        return None, True
                self._cond.wait(timeout)
            return None, False

    def _run(self, job: dict) -> None:
        cancel = self._cancel
        try:
            outcome = ("done", self._run_job(job, _Reporter(self, job, cancel), cancel))
        except PipelineInterrupted:
            outcome = ("interrupted",)
        except PipelineCancelled:
            outcome = ("cancelled",)
        except Exception as exc:
            coded = job_error_code(exc)
            if coded is not None:
                outcome = ("failed", str(exc), *coded)
            elif self._stopping:
                # The backend is shutting down; the child may have died from
                # that before it was stopped. The job is interrupted, not failed.
                outcome = ("cancelled",)
            else:
                log.warning(f"Job {job['id']} failed: {exc}")
                outcome = ("failed", str(exc), None, None)

        job_id = job["id"]
        if outcome[0] == "done":
            self._keep_step_times(job)
        with self._cond:
            deleting = job_id in self._deleting
            delete_result = outcome[0] != "done"
            try:
                events = self._record(job, outcome, deleting)
            except Exception as exc:
                log.exception(f"Could not record the outcome of job {job_id}; the queue is paused")
                # A finished job is a transcript whatever the queue's store says.
                events = [self._done_event(job, outcome[1])] if outcome[0] == "done" else []
                delete_result = exc
                self._paused = True
                self._paused_by_recording = False
                if outcome[0] != "done":
                    # Back to waiting if the store lets us; otherwise the
                    # next start of the backend does it (reset_running).
                    try:
                        self._store.update(job_id, status="waiting")
                    except Exception:
                        pass
            finally:
                if deleting:
                    self._deleting.discard(job_id)
                    self._delete_results[job_id] = delete_result
                self._running_id = None
                self._step = None
                self._progress = None
                self._cancel = None
                self._cond.notify_all()
        # The text so far goes with the job: a window drops it.
        self._emit(_text_event(job_id, 0, [], reset=True))
        self._publish(*events)

    # ── Progress of the running job ─────────────────────────────────────────

    def _on_step(self, step: str) -> None:
        with self._cond:
            self._step = step
            key = KEYS.get(step)
            self._shared_at = self._clock()
            if self._progress is not None and key is not None:
                self._progress.enter(key, self._shared_at)
        self._publish()

    def _on_share(self, share: float) -> None:
        with self._cond:
            if self._progress is None:
                return
            self._progress.set_share(share)
            now = self._clock()
            if now - self._shared_at < SHARE_PUBLISH_INTERVAL:
                return
            self._shared_at = now
        self._publish()

    def _on_text(self, job_id: str, fragments: list[dict]) -> None:
        with self._cond:
            if self._progress is None or self._running_id != job_id:
                return
            at = self._progress.add_fragments(fragments)
        self._emit(_text_event(job_id, at, fragments))

    def _on_meta(self, job: dict, fields: dict) -> None:
        with self._cond:
            if "audio_seconds" in fields:
                self._audio_seconds = fields["audio_seconds"]
            if "device" in fields:
                self._device = fields["device"]
                try:
                    history = self._store.recent_step_times(job, self._device)
                except Exception as exc:
                    log.warning(f"Could not read the step times of past jobs: {exc}")
                    history = []
                if self._progress is not None:
                    self._progress.expected = expected_seconds(history)
                    self._progress.weights = {step: weight for step, weight in
                                              weights_from_history(history, default_weights(self._device)).items()
                                              if step in self._progress.steps}

    def _keep_step_times(self, job: dict) -> None:
        """The steps' times of a finished job, for the next; never fails it."""
        with self._cond:
            progress, device, seconds = self._progress, self._device, self._audio_seconds
            if progress is None or device is None:
                return
            progress.finish(self._clock())
            steps = dict(progress.durations)
        try:
            self._store.record_step_times(job, device, steps, audio_seconds=seconds)
        except Exception as exc:
            log.warning(f"Could not keep the step times of job {job['id']}: {exc}")

    def _progress_state(self) -> dict | None:
        """Under the lock."""
        if self._progress is None or self._running_id is None:
            return None
        now = self._clock()
        return {"fraction": self._progress.fraction(now), "elapsed": self._progress.elapsed(now),
                "remaining": self._progress.remaining(now)}

    def text_event(self) -> dict | None:
        """The running job's text so far, whole, as one text_fragments event:
        what a window that connects gets after the snapshot."""
        with self._cond:
            if self._progress is None or self._running_id is None:
                return None
            return _text_event(self._running_id, 0, list(self._progress.fragments), reset=True)

    def live_text(self, job_id: str) -> list[dict] | None:
        """The text a live recording's light pass made, kept with its job."""
        return self._store.live_text(job_id)

    def recording_text(self, fragments: list[dict]) -> None:
        """New text of the live recording's light pass, sent as it comes."""
        with self._cond:
            if self._recording is None:
                return
            at = len(self._recording_text)
            self._recording_text.extend(fragments)
        self._emit(_text_event(None, at, fragments))

    def recording_text_event(self) -> dict | None:
        """The live recording's text so far, whole, as one text_fragments
        event: what a window that connects gets after the snapshot."""
        with self._cond:
            if self._recording is None:
                return None
            return _text_event(None, 0, list(self._recording_text), reset=True)

    def _record(self, job: dict, outcome: tuple, deleting: bool) -> list[dict]:
        """Store the outcome of a job (under the lock); the events to send."""
        job_id = job["id"]
        if outcome[0] == "done":
            self._store.delete(job_id)
            return [self._done_event(job, outcome[1])]
        if deleting:
            self._store.delete(job_id)
            self._discard_audio(job)
            return []
        if outcome[0] in ("cancelled", "interrupted"):
            self._store.update(job_id, status="waiting")
            if outcome[0] == "interrupted":
                # Stopped from outside (logout, shutdown, task manager):
                # don't start it or the next job again by ourselves.
                self._paused = True
                self._paused_by_recording = False
            return []
        _, error, code, language = outcome
        self._store.update(job_id, status="failed", error=error, error_code=code,
                           error_language=language)
        self._store.move_to_end(job_id)
        return [{"type": "job_failed", "job_id": job_id, "title": job["title"],
                 "error": error, "error_code": code, "error_language": language}]

    @staticmethod
    def _done_event(job: dict, transcript_id) -> dict:
        return {"type": "job_done", "job_id": job["id"], "title": job["title"], "transcript_id": transcript_id}

    # ── Queue control ───────────────────────────────────────────────────────

    def start(self) -> None:
        with self._cond:
            self._paused = False
            self._paused_by_recording = False
            self._cond.notify_all()
        self._publish()

    def pause(self) -> None:
        with self._cond:
            self._pause()
            self._paused_by_recording = False
        self._publish()

    def _pause(self) -> None:
        self._paused = True
        if self._cancel is not None:
            self._cancel.set()
        self._cond.notify_all()

    def recording_started(self, state: dict) -> None:
        """A live recording starts: the queue pauses and the running job stops."""
        with self._cond:
            self._recording = dict(state)
            self._recording_text = []
            if not self._paused:
                self._pause()
                self._paused_by_recording = True
        self._publish()

    def recording_updated(self, state: dict) -> None:
        with self._cond:
            self._recording = dict(state)
        self._publish()

    def recording_stopped(self, *events: dict) -> None:
        """Call after queuing the new recording (it then goes last); events
        (recording_failed, recording_source_lost, recording_system_silent) go out
        before the snapshot."""
        with self._cond:
            had_text = bool(self._recording_text)
            self._recording = None
            self._recording_text = []
            if self._paused_by_recording:
                self._paused_by_recording = False
                if self._start_mode == "auto":
                    self._paused = False
                    self._cond.notify_all()
        if had_text:
            # The text now belongs to the queued job (JobStore.live_text).
            self._emit(_text_event(None, 0, [], reset=True))
        self._publish(*events)

    def notify(self, event: dict) -> None:
        """An event of the live recording that changes nothing in the queue
        (mic_app_active, call_ended): sent to the subscribers as is."""
        self._publish(event)

    def set_start_mode(self, mode: str) -> None:
        if mode not in START_MODES:
            raise ValueError(f"start_mode must be one of {', '.join(START_MODES)}")
        with self._cond:
            self._store.set_setting("start_mode", mode)
            self._start_mode = mode
            self._cond.notify_all()
        self._publish()

    # ── Jobs ────────────────────────────────────────────────────────────────

    def add(self, audio_path: str, title: str, whisper_model: str, language: str | None,
            diarize: bool = True, kind: str = "transcribe", transcript_id: int | None = None,
            job_id: str | None = None, live_text: list[dict] | None = None,
            started_at: str | None = None, ended_at: str | None = None) -> dict:
        """TranscriptBusy if the recording of a job over one already has a job.
        job_id, live_text, started_at and ended_at: a live recording's id, its
        light pass's text and when it started and was stopped."""
        with self._cond:
            if transcript_id is not None and self._store.job_for_transcript(transcript_id) is not None:
                raise TranscriptBusy(transcript_id)
            job = self._store.add(audio_path=audio_path, title=title, whisper_model=whisper_model,
                                  language=language, diarize=diarize, kind=kind, transcript_id=transcript_id,
                                  job_id=job_id, live_text=live_text,
                                  started_at=started_at, ended_at=ended_at)
            self._cond.notify_all()
        self._publish()
        return job

    def add_many(self, jobs: list[dict]) -> list[dict]:
        """Several jobs, each with add()'s arguments, in this order: all or none.
        TranscriptBusy if the recording of any of them already has a job."""
        with self._cond:
            for job in jobs:
                transcript_id = job.get("transcript_id")
                if transcript_id is not None and self._store.job_for_transcript(transcript_id) is not None:
                    raise TranscriptBusy(transcript_id)
            added = [self._store.add(**job) for job in jobs]
            self._cond.notify_all()
        self._publish()
        return added

    def update(self, job_id: str, **fields) -> dict:
        unknown = set(fields) - _EDITABLE
        if unknown:
            raise ValueError(f"Not editable: {', '.join(sorted(unknown))}")
        with self._cond:
            self._require(job_id)
            if job_id == self._running_id:
                raise JobRunning(job_id)
            self._store.update(job_id, **fields)
            job = self._store.get(job_id)
        self._publish()
        return job

    def retry(self, job_id: str) -> dict:
        with self._cond:
            if self._require(job_id)["status"] != "failed":
                raise JobNotFailed(job_id)
            self._store.update(job_id, status="waiting", error=None, error_code=None, error_language=None)
            self._store.move_to_end(job_id)
            job = self._store.get(job_id)
            self._cond.notify_all()
        self._publish()
        return job

    def reorder(self, job_ids: list[str]) -> None:
        with self._cond:
            self._store.reorder(job_ids)
        self._publish()

    def delete(self, job_id: str) -> bool:
        """Delete a job and its audio; a running job is stopped first.
        False if there is no such job (or it finished meanwhile). A storage
        error while a running job was being removed is raised here."""
        with self._cond:
            job = self._store.get(job_id)
            if job is None:
                return False
            if job_id == self._running_id:
                self._deleting.add(job_id)
                self._cancel.set()
                while self._running_id == job_id:
                    self._cond.wait()
                result = self._delete_results.pop(job_id)
                if isinstance(result, Exception):
                    raise result
                return result
            self._store.delete(job_id)
            self._discard_audio(job)
        self._publish()
        return True

    def delete_many(self, job_ids: list[str]) -> int:
        """Delete several jobs and their audio, as delete() does each, with one
        snapshot after them all: the waiting ones go first, so none of them
        starts as the running one among them is stopped. Ids of jobs already
        gone are passed over. How many were deleted."""
        deleted = 0
        running = False
        with self._cond:
            for job_id in dict.fromkeys(job_ids):
                job = self._store.get(job_id)
                if job is None:
                    continue
                if job_id == self._running_id:
                    running = True
                    continue
                self._store.delete(job_id)
                self._discard_audio(job)
                deleted += 1
            if running:
                # The worker publishes as the job ends, with the others gone.
                job_id = self._running_id
                self._deleting.add(job_id)
                self._cancel.set()
                while self._running_id == job_id:
                    self._cond.wait()
                result = self._delete_results.pop(job_id)
                if isinstance(result, Exception):
                    raise result
                deleted += result
        if not running:
            self._publish()
        return deleted

    def job_for_transcript(self, transcript_id: int) -> dict | None:
        """The job over a finished recording (waiting, running or failed), if any."""
        with self._cond:
            return self._store.job_for_transcript(transcript_id)

    def delete_for_transcript(self, transcript_id: int) -> bool:
        """Delete the job of a recording that is being deleted, stopping it if
        it runs. False if it has none."""
        job = self.job_for_transcript(transcript_id)
        return job is not None and self.delete(job["id"])

    def _discard_audio(self, job: dict) -> None:
        """The audio of a deleted job, unless it belongs to a finished recording."""
        if job.get("transcript_id") is None:
            discard_owned_audio(job["audio_path"], self._recordings_dir)

    def _require(self, job_id: str) -> dict:
        job = self._store.get(job_id)
        if job is None:
            raise JobNotFound(job_id)
        return job

    # ── State ───────────────────────────────────────────────────────────────

    def audio_paths(self) -> set[str]:
        return self._store.audio_paths()

    def is_running(self) -> bool:
        with self._cond:
            return self._running_id is not None

    def running_job(self) -> dict | None:
        with self._cond:
            return self._store.get(self._running_id) if self._running_id else None

    def get(self, job_id: str) -> dict:
        """The job; JobNotFound if there is none."""
        with self._cond:
            return self._require(job_id)

    def prepare_restart(self) -> bool:
        """The backend is about to be restarted: start no new job. True once
        nothing runs (the restart may happen now), False while a job runs."""
        with self._cond:
            self._restart_until = time.monotonic() + RESTART_LEASE
            if self._running_id is not None:
                return False
            resume = not self._paused
            self._store.set_setting("resume_after_restart", str(time.time()) if resume else "")
            return True

    def cancel_restart(self) -> None:
        """The restart will not happen (nothing left to apply): the queue goes on."""
        with self._cond:
            if self._restart_until is not None:
                self._drop_restart()
                self._cond.notify_all()

    def _drop_restart(self) -> None:
        self._restart_until = None
        self._store.set_setting("resume_after_restart", "")

    def _resume_after_restart(self) -> bool:
        mark = self._store.get_setting("resume_after_restart", "")
        if not mark:
            return False
        self._store.set_setting("resume_after_restart", "")
        try:
            return time.time() - float(mark) < RESUME_AFTER_RESTART_WINDOW
        except ValueError:
            return False

    @contextmanager
    def hold(self):
        """Keep the worker from starting a job (data reset). Raises QueueBusy
        if a job is running now."""
        with self._cond:
            if self._running_id is not None:
                raise QueueBusy()
            self._held += 1
        try:
            yield
        finally:
            with self._cond:
                self._held -= 1
                self._cond.notify_all()

    def clear(self) -> int:
        """Remove every job (their audio is left to the caller)."""
        with self._cond:
            removed = self._store.clear()
        self._publish()
        return removed

    def snapshot(self) -> dict:
        with self._cond:
            return {
                "type": "snapshot",
                "paused": self._paused,
                "paused_by_recording": self._paused_by_recording,
                "recording": dict(self._recording) if self._recording else None,
                "start_mode": self._start_mode,
                "running_job_id": self._running_id,
                "step": self._step,
                "progress": self._progress_state(),
                "jobs": self._store.list(),
            }

    # ── Events ──────────────────────────────────────────────────────────────

    def subscribe(self, callback):
        """callback(event) gets job_done / job_failed events and a snapshot
        after every change, from whichever thread made it."""
        with self._cond:
            self._subscribers.append(callback)

        def unsubscribe():
            with self._cond:
                if callback in self._subscribers:
                    self._subscribers.remove(callback)
        return unsubscribe

    def _emit(self, event: dict) -> None:
        """One event, with no snapshot after it."""
        with self._publish_lock:
            with self._cond:
                subscribers = list(self._subscribers)
            for callback in subscribers:
                try:
                    callback(event)
                except Exception as exc:
                    log.warning(f"Queue subscriber failed: {exc}")

    def _publish(self, *events: dict) -> None:
        """Callbacks must be quick and must not block (they run under the
        publish lock)."""
        with self._publish_lock:
            snapshot = self.snapshot()
            with self._cond:
                subscribers = list(self._subscribers)
            for callback in subscribers:
                for event in (*events, snapshot):
                    try:
                        callback(event)
                    except Exception as exc:
                        log.warning(f"Queue subscriber failed: {exc}")


def _text_event(job_id: str | None, at: int, fragments: list[dict], reset: bool = False) -> dict:
    """Text Whisper made for a job (job_id None: for the live recording, by
    its light pass): `fragments` from index `at` of its text, or, with reset,
    its whole text (a window replaces what it had)."""
    owner = {"job_id": job_id} if job_id is not None else {"recording": True}
    return {"type": "text_fragments", "owner": owner, "at": at, "fragments": fragments, "reset": reset}


class _Reporter:
    """on_progress of a running job (see make_job_runner). A step raises
    PipelineCancelled once the job is cancelled, as on_progress always did."""

    def __init__(self, queue: TranscriptionQueue, job: dict, cancel: threading.Event):
        self._queue = queue
        self._job = job
        self._cancel = cancel

    def __call__(self, step: str) -> None:
        if self._cancel.is_set():
            raise PipelineCancelled()
        self._queue._on_step(step)

    def share(self, value: float) -> None:
        self._queue._on_share(value)

    def text(self, fragments: list[dict]) -> None:
        self._queue._on_text(self._job["id"], fragments)

    def meta(self, **fields) -> None:
        self._queue._on_meta(self._job, fields)
