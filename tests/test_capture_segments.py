"""A track made of segments (AudioCaptureService.end_segment, finish_recording).

A source muted, switched to another device or turned on mid-recording leaves
its track in pieces: each capture is a segment with its own start and end on
the recording's clock. When the recording stops, each track is built from its
segments over the whole recording, silence where nothing was captured, and the
tracks are levelled and mixed as before.

Tones stand for speech: 440 Hz on system audio, 2 kHz on the microphone.
"""
import shutil
import subprocess
import wave
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from app.services.audio_capture_service import AudioCaptureService, TrackSegment

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")

T0 = 1000.0


@pytest.fixture(autouse=True)
def _capture_files_in_tmp_path(tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.audio_capture_service.tempfile.gettempdir", lambda: str(tmp_path))


def _tone(freq, seconds, rate, channels):
    t = np.arange(int(seconds * rate)) / rate
    x = 0.3 * np.sin(2 * np.pi * freq * t)
    return np.repeat(x[:, None], channels, axis=1)


def _write(path, x, rate):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(x.shape[1])
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(np.round(np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def _segment(tmp_path, name, kind, freq, start, end, rate=48000, channels=1):
    path = tmp_path / f"{name}.wav"
    _write(path, _tone(freq, end - start, rate, channels), rate)
    return TrackSegment(kind=kind, path=str(path), started_at=T0 + start, ended_at=T0 + end)


def _read(path):
    with wave.open(str(path)) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float64) / 32768
        return x.reshape(-1, w.getnchannels()).mean(axis=1), w.getframerate()


def _band(x, rate, freq, start, end):
    seg = x[int(start * rate):int(end * rate)]
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg))))
    f = np.fft.rfftfreq(len(seg), 1 / rate)
    return float(spec[(f > freq - 30) & (f < freq + 30)].sum() / len(seg))


def _service(tmp_path):
    return AudioCaptureService(recordings_dir=tmp_path / "recordings")


# ── Ending a segment ─────────────────────────────────────────────────────────

def _popen_writing(content: bytes):
    def _popen(cmd, **_kwargs):
        Path(cmd[-1]).write_bytes(content)
        proc = MagicMock()

        def _wait(timeout=None):
            if timeout is not None and timeout < 1 and not proc.send_signal.called:
                raise subprocess.TimeoutExpired("capture", timeout)
            return 0
        proc.wait = MagicMock(side_effect=_wait)
        proc.poll = MagicMock(return_value=None)
        return proc
    return _popen


def test_ending_a_segment_stops_its_capture_and_keeps_its_file(tmp_path):
    svc = _service(tmp_path)
    with patch("app.services.audio_capture_service.sys.platform", "linux"), \
         patch("app.services.audio_capture_service.shutil.which", side_effect=lambda n: None if n == "pactl" else f"/usr/bin/{n}"), \
         patch("app.services.audio_capture_service.subprocess.Popen", side_effect=_popen_writing(b"RIFF" + bytes(100))):
        job = svc.start_capture(kind="mic")
        started = svc.started_at(job)
        segment = svc.end_segment(job)
    assert segment.kind == "mic"
    assert segment.started_at == started
    assert segment.ended_at >= started
    assert Path(segment.path).exists()
    assert not svc.has_active_jobs()


def test_a_recording_without_ended_segments_stops_as_before(tmp_path):
    svc = _service(tmp_path)
    with patch.object(svc, "stop_recording", return_value="/r/sonorus-rec-x.wav") as stop:
        assert svc.finish_recording({"system": "s", "mic": "m"}, []) == "/r/sonorus-rec-x.wav"
    stop.assert_called_once_with(system_job="s", mic_job="m")


def test_a_discarded_segment_leaves_no_file(tmp_path):
    seg = _segment(tmp_path, "m1", "mic", 2000, 0, 1)
    _service(tmp_path).discard_segment(seg)
    assert not Path(seg.path).exists()


# ── Building the tracks ──────────────────────────────────────────────────────

@needs_ffmpeg
def test_a_muted_stretch_is_silence_in_the_recording_and_the_rest_keeps_its_time(tmp_path):
    svc = _service(tmp_path)
    segments = [
        _segment(tmp_path, "sys", "system", 440, 0, 4, rate=44100, channels=2),
        _segment(tmp_path, "mic1", "mic", 2000, 0.2, 1.5),
        _segment(tmp_path, "mic2", "mic", 2000, 2.5, 4),
    ]
    final = svc.finish_recording({}, segments, end=T0 + 4)
    x, rate = _read(final)
    assert len(x) / rate == pytest.approx(4, abs=0.05)
    mic_on = _band(x, rate, 2000, 0.5, 1.2)
    assert _band(x, rate, 2000, 1.7, 2.3) < mic_on * 0.01, "the microphone was heard while muted"
    assert _band(x, rate, 2000, 2.8, 3.6) > mic_on * 0.5
    assert _band(x, rate, 440, 1.7, 2.3) > _band(x, rate, 440, 0.5, 1.2) * 0.5
    assert Path(final).parent == tmp_path / "recordings"
    assert not any(Path(s.path).exists() for s in segments)


@needs_ffmpeg
def test_a_source_turned_on_late_starts_where_it_was_turned_on(tmp_path):
    svc = _service(tmp_path)
    segments = [
        _segment(tmp_path, "mic", "mic", 2000, 0, 5),
        _segment(tmp_path, "sys", "system", 440, 3, 5, channels=2),
    ]
    x, rate = _read(svc.finish_recording({}, segments, end=T0 + 5))
    assert len(x) / rate == pytest.approx(5, abs=0.05)
    assert _band(x, rate, 440, 0.5, 2.5) < _band(x, rate, 440, 3.5, 4.5) * 0.01


@needs_ffmpeg
def test_one_track_alone_is_built_over_the_whole_recording(tmp_path):
    svc = _service(tmp_path)
    segments = [_segment(tmp_path, "a", "mic", 2000, 0, 1), _segment(tmp_path, "b", "mic", 2000, 2, 3)]
    x, rate = _read(svc.finish_recording({}, segments, end=T0 + 3.5))
    assert len(x) / rate == pytest.approx(3.5, abs=0.05)
    assert _band(x, rate, 2000, 1.2, 1.8) < _band(x, rate, 2000, 0.2, 0.8) * 0.01


def test_nothing_recorded_at_all_is_an_error(tmp_path):
    svc = _service(tmp_path)
    empty = tmp_path / "empty.wav"
    empty.write_bytes(b"")
    with pytest.raises(RuntimeError, match="Nothing was recorded"):
        svc.finish_recording({}, [TrackSegment("mic", str(empty), T0, T0 + 0.2)], end=T0 + 1)


@needs_ffmpeg
def test_an_empty_segment_of_a_quick_mute_is_left_out(tmp_path):
    svc = _service(tmp_path)
    empty = tmp_path / "empty.wav"
    empty.write_bytes(b"")
    segments = [_segment(tmp_path, "mic", "mic", 2000, 0, 2), TrackSegment("system", str(empty), T0, T0 + 0.1)]
    x, rate = _read(svc.finish_recording({}, segments, end=T0 + 2))
    assert len(x) / rate == pytest.approx(2, abs=0.05)


def test_a_system_segment_of_zeros_may_be_a_refused_permission_on_macos(tmp_path):
    svc = _service(tmp_path)
    zeros = tmp_path / "zeros.wav"
    _write(zeros, np.zeros((4800, 2)), 48000)
    segment = TrackSegment("system", str(zeros), T0, T0 + 0.1)
    with patch("app.services.audio_capture_service.sys.platform", "darwin"):
        assert svc.segment_only_silence(segment)
    with patch("app.services.audio_capture_service.sys.platform", "linux"):
        assert not svc.segment_only_silence(segment)
