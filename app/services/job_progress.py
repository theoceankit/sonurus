"""The progress of the running transcription job: the share of it done, how
long it has run, about how long is left, and the text Whisper has made so far.

Plain state with no threads or clock of its own: TranscriptionQueue keeps one
per running job, under its lock, and passes the time in.

The share done counts the job's steps (job_steps.steps_of) with weights: how
much of a whole job each step takes. They come from the steps' times of the
last jobs of the same kind on the same device and model (weights_from_history),
or the device's default_weights() before there are any.
"""
from statistics import median

# Shares of a job each step takes, before this machine has a history of its own:
# measured with large-v3 on a 10- and a 38-minute meeting on a GPU (RTX 4060) and a
# 3-minute one on the CPU. Diarization is the slow part on the CPU. DEFAULT_WEIGHTS,
# their average, holds until the job says its device.
GPU_WEIGHTS = {
    "load": 0.08,
    "transcribe": 0.43,
    "align": 0.10,
    "diarize": 0.36,
    "voices": 0.015,
    "build": 0.01,
    "save": 0.005,
}
CPU_WEIGHTS = {
    "load": 0.04,
    "transcribe": 0.34,
    "align": 0.07,
    "diarize": 0.53,
    "voices": 0.015,
    "build": 0.01,
    "save": 0.005,
}
DEFAULT_WEIGHTS = {step: (GPU_WEIGHTS[step] + CPU_WEIGHTS[step]) / 2 for step in GPU_WEIGHTS}


def default_weights(device: str | None) -> dict[str, float]:
    """The weights of a job on this device before there is a history."""
    return {"cuda": GPU_WEIGHTS, "cpu": CPU_WEIGHTS}.get(device or "", DEFAULT_WEIGHTS)


# Steps that report no share of their own fill by the time they usually take
# (expected_seconds), never further than TIME_SHARE_CAP: loading the models is a
# tenth of a short job on a GPU, and the fill would stand still through it.
TIMED_STEPS = ("load", "build", "save")
DEFAULT_SECONDS = {"load": 6.0, "build": 0.5, "save": 0.5}
TIME_SHARE_CAP = 0.9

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
        # How long the steps that report no share usually take (expected_seconds()).
        self.expected: dict[str, float] = dict(DEFAULT_SECONDS)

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

    def fraction(self, now: float | None = None) -> float:
        """The share of the job done; given the time, a step that reports no share
        counts by the time it usually takes."""
        total = sum(self.weights.values())
        if self.step is None or total <= 0:
            return 0.0
        index = self.steps.index(self.step)
        share = self.share
        seconds = self.expected.get(self.step)
        if now is not None and self.step in TIMED_STEPS and seconds:
            share = max(share, min(TIME_SHARE_CAP, (now - self._step_started) / seconds))
        done = sum(self.weights[s] for s in self.steps[:index]) + self.weights[self.step] * share
        return min(1.0, done / total)

    def elapsed(self, now: float) -> float:
        return max(0.0, now - self.started)

    def remaining(self, now: float) -> float | None:
        """About how many seconds are left, or None while it cannot be told."""
        fraction, elapsed = self.fraction(now), self.elapsed(now)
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


def expected_seconds(history: list[dict[str, float]]) -> dict[str, float]:
    """How long each step that reports no share usually takes: the median over
    past jobs (one dict of seconds per job), or DEFAULT_SECONDS."""
    expected = dict(DEFAULT_SECONDS)
    for step in TIMED_STEPS:
        seconds = [job[step] for job in history if job.get(step)]
        if seconds:
            expected[step] = median(seconds)
    return expected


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
