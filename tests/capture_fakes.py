"""A stand-in for AudioCaptureService in recording tests: tracks capture jobs
without processes or ffmpeg. No app imports."""
from types import SimpleNamespace


class FakeCapture:
    """Tracks capture jobs like AudioCaptureService, without processes."""

    def __init__(self, tmp_path):
        self.tmp = tmp_path
        self.jobs: dict[str, dict] = {}
        self.fail_start: dict[str, Exception] = {}
        self.fail_stop: Exception | None = None
        self.stopped: list[tuple] = []
        self.discarded: list[str] = []
        # Kinds whose track holds zeros only where that may be a refused permission.
        self.only_zeros: set[str] = set()
        self.clock = 1000.0
        # Segments of tracks muted, switched or turned off mid-recording.
        self.ended: list[dict] = []
        # What each finish_recording() was given: (live jobs by kind, ended segments).
        self.finished: list[tuple[dict, list]] = []
        self.sources_available = True
        self._started = 0

    def start_capture(self, source_id=None, kind="system"):
        if kind in self.fail_start:
            raise self.fail_start[kind]
        self._started += 1
        job_id = f"{kind}-{self._started}"
        self.clock += 0.1
        self.jobs[job_id] = {"kind": kind, "source": source_id, "alive": True, "started_at": self.clock}
        return job_id

    def started_at(self, job_id):
        return self.jobs[job_id]["started_at"]

    def track_path(self, job_id):
        """Where a track is written; a test may write a WAV there."""
        return str(self.tmp / f"track-{job_id}.wav")

    def capture_pids(self):
        return set()

    def alive(self, job_id):
        return job_id in self.jobs and self.jobs[job_id]["alive"]

    def only_silence(self, job_id):
        return job_id in self.jobs and self.jobs[job_id]["kind"] in self.only_zeros

    def lose(self, kind):
        for job in self.jobs.values():
            if job["kind"] == kind:
                job["alive"] = False

    def end_segment(self, job_id):
        """Stop one capture and keep what it wrote, as a segment of its track."""
        job = self.jobs.pop(job_id)
        self.clock += 1.0
        segment = SimpleNamespace(kind=job["kind"], job=job_id, source=job["source"],
                                  started_at=job["started_at"], ended_at=self.clock)
        self.ended.append(segment)
        return segment

    def finish_recording(self, live, ended):
        self.finished.append((dict(live), list(ended)))
        self.stopped.append((live.get("system"), live.get("mic")))
        for job_id in live.values():
            self.jobs.pop(job_id, None)
        if self.fail_stop:
            raise self.fail_stop
        self.tmp.mkdir(parents=True, exist_ok=True)
        name = live.get("system") or live.get("mic") or ended[0].job
        path = self.tmp / f"sonorus-rec-{name}.wav"
        path.write_bytes(b"RIFF")
        return str(path)

    def segment_only_silence(self, segment):
        return segment.kind == "system" and "system" in self.only_zeros

    def discard(self, job_id):
        self.discarded.append(job_id)
        self.jobs.pop(job_id, None)

    def discard_segment(self, segment):
        self.discarded.append(segment.job)

    def discard_all(self):
        for job_id in list(self.jobs):
            self.discard(job_id)

    def has_active_jobs(self):
        return bool(self.jobs)

    def get_inputs(self):
        return [{"id": "alsa_input.maono", "label": "Maono"}]

    def get_sources(self):
        if not self.sources_available:
            return []
        return [{"id": "@DEFAULT_MONITOR@", "label": "System audio (default)"}]
