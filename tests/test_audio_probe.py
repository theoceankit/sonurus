"""probe_audio — a quick read of the start of a job's file before any model
loads: a file ffmpeg cannot read, or one without sound, fails the job at once
with audio_unreadable instead of after minutes of loading models."""
import shutil
import subprocess
from unittest.mock import patch

import pytest

from app.services.audio_probe import AudioUnreadableError, probe_audio

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", *args], check=True)


@needs_ffmpeg
def test_a_readable_audio_file_passes(tmp_path):
    path = tmp_path / "call.wav"
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=2", str(path))
    probe_audio(str(path))


@needs_ffmpeg
@pytest.mark.parametrize("content", [b"", b"this is not audio\n" * 50], ids=["empty", "text"])
def test_a_file_ffmpeg_cannot_read_is_unreadable(tmp_path, content):
    path = tmp_path / "call.wav"
    path.write_bytes(content)
    with pytest.raises(AudioUnreadableError) as exc:
        probe_audio(str(path))
    assert exc.value.job_error_code == "audio_unreadable"
    assert str(exc.value)  # ffmpeg's reason, for the log


@needs_ffmpeg
def test_a_file_without_sound_is_unreadable(tmp_path):
    path = tmp_path / "screen.mp4"
    _ffmpeg("-f", "lavfi", "-i", "color=c=black:s=64x64:d=1", "-pix_fmt", "yuv420p", str(path))
    with pytest.raises(AudioUnreadableError):
        probe_audio(str(path))


@needs_ffmpeg
def test_a_missing_file_is_unreadable(tmp_path):
    with pytest.raises(AudioUnreadableError):
        probe_audio(str(tmp_path / "gone.wav"))


def test_without_ffmpeg_the_file_is_not_blamed(tmp_path):
    path = tmp_path / "call.wav"
    path.write_bytes(b"RIFF")
    with patch("app.services.audio_probe.subprocess.run", side_effect=FileNotFoundError("ffmpeg")):
        with pytest.raises(Exception) as exc:
            probe_audio(str(path))
    assert not isinstance(exc.value, AudioUnreadableError)
