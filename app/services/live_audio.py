"""The sound of a live recording as its light pass hears it: the tracks being
written, mixed on the recording's own time line, mono at 16 kHz.

Each capture writes a WAV file while it runs (AudioCaptureService); a source
muted or switched ends its file and a new one starts later. A TrackTail reads
what one file gained since the last look and resamples it; LiveMix puts each
file where its capture started on the recording's time line (0: the start of
the recording) and adds them up. Time no capture covers is silence: a muted
source records nothing, and the mix holds zeros there.

The mix gives out only what every running capture has written, so a capture
that writes in bursts is waited for; but never more than LAG_SEC behind the
clock: a capture that went quiet (Windows loopback writes nothing while
nothing plays on some drivers) is taken as silence from then.
"""
import numpy as np

from app.services.track_silence import _Format, _read_format

RATE = 16000
# How far behind the clock the mix waits for a capture that has not written.
LAG_SEC = 1.5
# Read no more than this of a file at once.
MAX_READ_SEC = 60.0


class TrackTail:
    """The samples a growing WAV file gained since the last read, mono at
    RATE. `start` is where the file's first sample falls on the recording's
    time line, in seconds."""

    def __init__(self, path: str, start: float):
        self.path = path
        self.start = start
        self._format: _Format | None = None
        self._offset = 0
        # Resampling: source samples not used yet, and how many source
        # samples came before them.
        self._carry = np.zeros(0, dtype=np.float64)
        self._carry_index = 0
        self._next_out = 0  # index of the next output sample
        self.samples = 0    # output samples given so far

    @property
    def end(self) -> float:
        """Where the samples given so far end on the time line."""
        return self.start + self.samples / RATE

    def read(self) -> np.ndarray:
        if self._format is None:
            self._format = _read_format(self.path)
            if self._format is None:
                return np.zeros(0, dtype=np.float32)
            self._offset = self._format.data_start
        fmt = self._format
        try:
            with open(self.path, "rb") as f:
                end = f.seek(0, 2)
                usable = (end - self._offset) // fmt.frame * fmt.frame
                usable = min(usable, int(MAX_READ_SEC * fmt.rate) * fmt.frame)
                if usable <= 0:
                    return np.zeros(0, dtype=np.float32)
                f.seek(self._offset)
                data = f.read(usable)
        except OSError:
            return np.zeros(0, dtype=np.float32)
        usable = len(data) // fmt.frame * fmt.frame
        self._offset += usable
        samples = np.frombuffer(data[:usable], dtype="<i2" if fmt.dtype == "int16" else "<f4").astype(np.float64)
        if fmt.dtype == "int16":
            samples /= 32768.0
        mono = samples.reshape(-1, fmt.channels).mean(axis=1)
        out = self._resample(mono, fmt.rate)
        self.samples += len(out)
        return out

    def _resample(self, mono: np.ndarray, rate: int) -> np.ndarray:
        """Linear resampling to RATE across reads, after a box filter as wide
        as the step, so a 48 kHz voice does not fold over into the band."""
        source = np.concatenate([self._carry, mono])
        if rate == RATE:
            self._carry = np.zeros(0, dtype=np.float64)
            self._carry_index += len(source)
            return source.astype(np.float32)
        step = rate / RATE
        width = max(1, int(round(step)))
        smooth = np.convolve(source, np.ones(width) / width, mode="same") if width > 1 else source
        last = self._carry_index + len(source) - 1  # source index of the last sample in hand
        count = int(np.floor(last / step)) - self._next_out + 1
        if count <= 0:
            self._carry = source
            return np.zeros(0, dtype=np.float32)
        positions = (self._next_out + np.arange(count)) * step - self._carry_index
        out = np.interp(positions, np.arange(len(source)), smooth)
        self._next_out += count
        # Keep what the next output samples still need (and the filter's edge).
        keep_from = max(0, int(np.floor(self._next_out * step)) - self._carry_index - width)
        self._carry = source[keep_from:]
        self._carry_index += keep_from
        return out.astype(np.float32)


class LiveMix:
    """The tracks of a live recording mixed on its time line. set_tracks()
    names the files being written now; read(now) gives the mix from where the
    last read ended, as (start in seconds, samples)."""

    def __init__(self):
        self._tails: dict[str, TrackTail] = {}
        # Each file's samples read but not mixed yet; they end where its tail ends.
        self._pending: dict[str, np.ndarray] = {}
        self._finished: set[str] = set()  # files no longer written, mixed once more
        self.done = 0  # samples of the time line given out

    def set_tracks(self, tracks: dict[str, float]) -> None:
        """The files written now, by path, each with the time its capture
        started on the recording's time line. A file no longer listed is read
        once more at the next read, mixed and let go."""
        for path in self._tails:
            if path not in tracks:
                self._finished.add(path)
        for path, start in tracks.items():
            if path not in self._tails:
                self._tails[path] = TrackTail(path, start)
                self._pending[path] = np.zeros(0, dtype=np.float32)

    def skip_to(self, seconds: float) -> None:
        """Drop everything before `seconds`: the light pass fell behind."""
        self.done = max(self.done, int(seconds * RATE))

    def read(self, now: float) -> tuple[float, np.ndarray]:
        """The mix from where the last read ended up to what every running
        capture has written, or up to `now` - LAG_SEC for a capture that is
        behind that. Files that ended are mixed in whole."""
        for path, tail in self._tails.items():
            new = tail.read()
            if len(new):
                self._pending[path] = np.concatenate([self._pending[path], new])
        floor = int((now - LAG_SEC) * RATE)
        running_ends = [self._end(p) for p in self._tails if p not in self._finished]
        ready = max(min(running_ends) if running_ends else floor, floor)
        # A file no longer written is mixed whole, whatever the clock says.
        ready = max([ready] + [self._end(p) for p in self._finished])
        start = self.done
        mix = np.zeros(max(0, ready - start), dtype=np.float32)
        for path in self._tails:
            samples = self._pending[path]
            first = self._end(path) - len(samples)
            lo, hi = max(first, start), min(first + len(samples), ready)
            if hi > lo:
                mix[lo - start:hi - start] += samples[lo - first:hi - first]
            # What lies before the new end is mixed, or came too late for it.
            self._pending[path] = samples[max(0, min(len(samples), max(ready, start) - first)):]
        for path in list(self._finished):
            del self._tails[path], self._pending[path]
        self._finished.clear()
        self.done = max(start, ready)
        np.clip(mix, -1.0, 1.0, out=mix)
        return start / RATE, mix

    def _end(self, path: str) -> int:
        """Where the samples read from the file end on the time line."""
        tail = self._tails[path]
        return int(round(tail.start * RATE)) + tail.samples
