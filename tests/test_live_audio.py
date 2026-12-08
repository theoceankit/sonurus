"""The sound of a live recording for its light pass: growing WAV files of the
captures, mono 16 kHz, mixed on the recording's time line."""
import struct

import numpy as np
import pytest

from app.services.live_audio import RATE, LiveMix, TrackTail


def _header(rate=48000, channels=1, dtype="int16"):
    bits, tag = (16, 1) if dtype == "int16" else (32, 3)
    block = channels * bits // 8
    fmt = struct.pack("<HHIIHH", tag, channels, rate, rate * block, block, bits)
    # Sizes left at 0, as a capture still writing leaves them.
    return b"RIFF" + struct.pack("<I", 0) + b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt \
        + b"data" + struct.pack("<I", 0)


def _samples(seconds, rate=48000, channels=1, value=0.5, dtype="int16"):
    n = int(seconds * rate)
    data = np.full((n, channels), value, dtype=np.float64)
    if dtype == "int16":
        return (data * 32767).astype("<i2").tobytes()
    return data.astype("<f4").tobytes()


class Track:
    """A WAV file a capture is writing."""

    def __init__(self, path, rate=48000, channels=1, dtype="int16"):
        self.path, self.rate, self.channels, self.dtype = str(path), rate, channels, dtype
        with open(self.path, "wb") as f:
            f.write(_header(rate, channels, dtype))

    def write(self, seconds, value=0.5):
        with open(self.path, "ab") as f:
            f.write(_samples(seconds, self.rate, self.channels, value, self.dtype))


# ── One file ─────────────────────────────────────────────────────────────────

def test_a_tail_gives_what_the_file_gained_at_16_khz(tmp_path):
    track = Track(tmp_path / "a.wav")
    tail = TrackTail(track.path, start=0.0)
    track.write(1.0)
    first = tail.read()
    track.write(1.0)
    second = tail.read()
    total = len(first) + len(second)
    assert abs(total - 2 * RATE) <= 2
    assert np.allclose(second[10:-10], 0.5, atol=0.01)
    assert tail.read().size == 0


def test_a_tail_reads_nothing_before_the_header(tmp_path):
    path = tmp_path / "a.wav"
    path.write_bytes(b"")
    assert TrackTail(str(path), 0.0).read().size == 0


@pytest.mark.parametrize("rate,channels,dtype", [(44100, 2, "float32"), (16000, 1, "int16"), (48000, 2, "int16")])
def test_a_tail_takes_the_formats_captures_write(tmp_path, rate, channels, dtype):
    track = Track(tmp_path / "a.wav", rate, channels, dtype)
    tail = TrackTail(track.path, 0.0)
    track.write(2.0, value=-0.25)
    out = np.concatenate([tail.read()])
    assert abs(len(out) - 2 * RATE) <= 2
    assert np.allclose(out[20:-20], -0.25, atol=0.01)


def test_a_tail_keeps_time_across_many_small_reads(tmp_path):
    track = Track(tmp_path / "a.wav")
    tail = TrackTail(track.path, 0.0)
    total = 0
    for _ in range(100):
        track.write(0.0137)
        total += len(tail.read())
    assert abs(total - 100 * int(0.0137 * 48000) // 3) <= 2
    assert tail.end == pytest.approx(total / RATE)


# ── The mix ──────────────────────────────────────────────────────────────────

def test_the_mix_waits_for_the_track_that_wrote_least(tmp_path):
    mic, system = Track(tmp_path / "mic.wav"), Track(tmp_path / "sys.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0, system.path: 0.0})
    mic.write(2.0, 0.25)
    system.write(1.0, 0.25)
    start, out = mix.read(now=2.0)
    assert start == 0.0
    assert abs(len(out) - RATE) <= 2
    assert np.allclose(out[20:-20], 0.5, atol=0.01)
    system.write(1.0, 0.25)
    start, out = mix.read(now=2.1)
    assert start == pytest.approx(1.0, abs=0.001)
    assert abs(len(out) - RATE) <= 2


def test_a_track_that_started_later_is_placed_where_it_started(tmp_path):
    mic, system = Track(tmp_path / "mic.wav"), Track(tmp_path / "sys.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0, system.path: 0.5})
    mic.write(2.0, 0.25)
    system.write(1.5, 0.5)
    _, out = mix.read(now=2.0)
    assert abs(len(out) - 2 * RATE) <= 2
    assert np.allclose(out[100:int(0.45 * RATE)], 0.25, atol=0.01)
    assert np.allclose(out[int(0.55 * RATE):-100], 0.75, atol=0.01)


def test_a_track_that_writes_nothing_is_silence_once_the_clock_is_past_it(tmp_path):
    mic, system = Track(tmp_path / "mic.wav"), Track(tmp_path / "sys.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0, system.path: 0.0})
    mic.write(5.0, 0.25)
    _, out = mix.read(now=5.0)
    assert abs(len(out) - int((5.0 - 1.5) * RATE)) <= 2
    assert np.allclose(out[20:-20], 0.25, atol=0.01)


def test_a_muted_track_is_mixed_to_its_end_then_time_goes_on_in_silence(tmp_path):
    mic = Track(tmp_path / "mic.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0})
    mic.write(1.0, 0.25)
    mix.read(now=1.0)
    mic.write(1.0, 0.25)
    mix.set_tracks({})                    # muted: the file is not written any more
    _, out = mix.read(now=10.0)
    assert abs(mix.done - int(8.5 * RATE)) <= 2
    assert np.allclose(out[100:RATE - 100], 0.25, atol=0.01)
    assert np.allclose(out[RATE + 100:], 0.0)


def test_a_new_file_of_a_source_continues_the_time_line(tmp_path):
    first, second = Track(tmp_path / "mic-1.wav"), Track(tmp_path / "mic-2.wav")
    mix = LiveMix()
    mix.set_tracks({first.path: 0.0})
    first.write(1.0, 0.25)
    mix.read(now=1.0)
    mix.set_tracks({second.path: 3.0})    # switched to another microphone 2 s later
    second.write(1.0, 0.5)
    _, out = mix.read(now=4.0)
    assert mix.done == pytest.approx(4 * RATE, abs=2)
    assert np.allclose(out[-RATE + 100:-100], 0.5, atol=0.01)


def test_skipping_drops_what_lies_before_and_goes_on_from_there(tmp_path):
    mic = Track(tmp_path / "mic.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0})
    mic.write(10.0, 0.25)
    mix.skip_to(8.0)
    start, out = mix.read(now=10.0)
    assert start == pytest.approx(8.0)
    assert abs(len(out) - 2 * RATE) <= 2


def test_loud_tracks_are_clipped_not_wrapped(tmp_path):
    mic, system = Track(tmp_path / "mic.wav"), Track(tmp_path / "sys.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0, system.path: 0.0})
    mic.write(1.0, 0.9)
    system.write(1.0, 0.9)
    _, out = mix.read(now=1.0)
    assert out.max() <= 1.0 and out.min() >= -1.0


def test_a_track_that_ended_is_mixed_whole_even_ahead_of_the_clock(tmp_path):
    mic = Track(tmp_path / "mic.wav")
    mix = LiveMix()
    mix.set_tracks({mic.path: 0.0})
    mic.write(2.0, 0.25)
    mix.set_tracks({})                    # the recording ends
    _, out = mix.read(now=2.0)
    assert abs(len(out) - 2 * RATE) <= 2
