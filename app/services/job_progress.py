"""The progress of the running transcription job: the share of it done, how
long it has run, about how long is left, and the text Whisper has made so far.

Plain state with no threads or clock of its own: TranscriptionQueue keeps one
per running job, under its lock, and passes the time in.

The share done counts the job's steps (job_steps.steps_of) with weights: how
much of a whole job each step takes. They come from the steps' times of the
last jobs of the same kind on the same device and model (weights_from_history),
or DEFAULT_WEIGHTS before there are any.
"""
from statistics import median

# The steps of a 10-minute meeting with large-v3 on a GPU (RTX 4060: 6, 22,
# 5.5, 17.6, 0.6 s) and of a 3-minute one on the CPU (5.6, 44.5, 9.2, 68.7,
# 1.9 s), each as shares of its job, averaged. Diarization is the slow part on
# the CPU. Only the first jobs on a machine use them: then its own history
# takes over.
DEFAULT_WEIGHTS = {
    "load": 0.078,
    "transcribe": 0.376,
    "align": 0.087,
    "diarize": 0.427,
    "voices": 0.013,
    "build": 0.012,
    "save": 0.007,
}

# No estimate before the job is this far, nor this many seconds in: the models
# load at the start, whatever the length of the audio.
MIN_FRACTION = 0.05
MIN_SECONDS = 20
# The estimate goes down as the job does, but up only when it is this far off:
# a figure that rises and falls by a little reads as noise.
RISE_SECONDS = 60


class JobProgress:
    def __init__(self, steps: list[str], weights: dict[str, float], now: float):
        self.steps = list(steps)
        self.weights = {step: weights.get(step, 0.0) for step in self.steps}
        self.started = now
        self.step: str | None = None
        self.share = 0.0
        self.durations: dict[str, float] = {}
        self.fragments: list[dict] = []
        self._step_started = now
        self._shown: tuple[float, float] | None = None   # (seconds left, at what time)

    def enter(self, step: str, now: float) -> None:
        """The job is on `step` from `now`. The step it was on is done."""
        if step not in self.steps or step == self.step:
            return
        self._close(now)
        self.step = step
        self.share = 0.0
        self._step_started = now

    def set_share(self, share: float) -> None:
        """How much of the current step is done, from 0 to 1; never back."""
        self.share = max(self.share, min(1.0, max(0.0, share)))

    def finish(self, now: float) -> None:
        self._close(now)
        self.step = None

    def _close(self, now: float) -> None:
        if self.step is not None:
            self.durations[self.step] = self.durations.get(self.step, 0.0) + now - self._step_started

    def fraction(self) -> float:
        total = sum(self.weights.values())
        if self.step is None or total <= 0:
            return 0.0
        index = self.steps.index(self.step)
        done = sum(self.weights[s] for s in self.steps[:index]) + self.weights[self.step] * self.share
        return min(1.0, done / total)

    def elapsed(self, now: float) -> float:
        return max(0.0, now - self.started)

    def remaining(self, now: float) -> float | None:
        """About how many seconds are left, or None while it cannot be told."""
        fraction, elapsed = self.fraction(), self.elapsed(now)
        if fraction < MIN_FRACTION or elapsed < MIN_SECONDS:
            return None
        pace = elapsed * (1 - fraction) / fraction
        if self._shown is not None:
            left, at = self._shown
            counted = left - (now - at)
            if counted <= pace <= counted + RISE_SECONDS:
                return max(0.0, counted)
        self._shown = (pace, now)
        return max(0.0, pace)

    def add_fragments(self, fragments: list[dict]) -> int:
        """Keep text Whisper has made; returns the index of the first one."""
        at = len(self.fragments)
        self.fragments.extend(fragments)
        return at


def weights_from_history(history: list[dict[str, float]], defaults: dict[str, float]) -> dict[str, float]:
    """Weights of the steps from the seconds each step took in past jobs (one
    dict per job): the median share of each step. A step no past job ran keeps
    its share of `defaults`."""
    if not history:
        return dict(defaults)
    shares: dict[str, list[float]] = {}
    for job in history:
        total = sum(job.values())
        if total <= 0:
            continue
        for step, seconds in job.items():
            shares.setdefault(step, []).append(seconds / total)
    if not shares:
        return dict(defaults)
    default_total = sum(defaults.values()) or 1.0
    weights = {step: defaults[step] / default_total for step in defaults}
    weights.update({step: median(values) for step, values in shares.items()})
    return weights
