"""Tests for app/services/audio_export.py — the audio of a recording as an mp3."""
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path
from unittest.mock import patch

import pytest

import app.config as config
from app.services import audio_export
from app.services.audio_export import AudioExportError, AudioExportStalled, mp3_of, remove_orphan_exports


def _tone(path: Path, seconds: float = 0.5) -> Path:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\x00\x10" * int(16000 * seconds))
    return path


def _fake_ffmpeg(script: str):
    """A stand-in for _command(): a Python process running script, with the
    output file as sys.argv[1], stdout and stderr as ffmpeg's."""
    made = []

    def command(audio_path, out):
        made.append(out)
        return [sys.executable, "-c", script, out]

    return command, made


_ENCODES = """
import sys
open(sys.argv[1], 'wb').write(b'mp3')
print('out_time_us=500000', 'total_size=3', 'progress=end', sep='\\n', flush=True)
"""

_FAILS = """
import sys
open(sys.argv[1], 'wb').write(b'half')
sys.stderr.write('some line\\nInvalid data found\\n')
sys.exit(1)
"""

# ffmpeg stuck on its input still prints a report each stats period, with
# nothing in it moving.
_STALLS = """
import sys, time
open(sys.argv[1], 'wb').write(b'half')
while True:
    print('out_time_us=1000', 'total_size=4', 'progress=continue', sep='\\n', flush=True)
    time.sleep(0.05)
"""

_SILENT = """
import sys, time
open(sys.argv[1], 'wb').write(b'')
time.sleep(60)
"""

# Slower than the stall limit in all, but moving all the time.
_SLOW = """
import sys, time
for i in range(1, 9):
    print(f'out_time_us={i * 100000}', f'total_size={i * 10}', 'progress=continue', sep='\\n', flush=True)
    time.sleep(0.15)
open(sys.argv[1], 'wb').write(b'slow mp3')
print('progress=end', flush=True)
"""


def test_an_mp3_is_handed_over_as_it_is(tmp_path):
    audio = tmp_path / "talk.MP3"
    audio.write_bytes(b"ID3 not really")

    with patch.object(subprocess, "Popen") as popen:
        mp3 = mp3_of(str(audio))

    popen.assert_not_called()
    assert mp3.path == str(audio)
    assert not mp3.temporary


def test_ffmpeg_encodes_the_first_audio_stream_and_reports_its_progress():
    cmd = audio_export._command("/in/talk.wav", "/tmp/out.mp3")
    assert cmd[cmd.index("-i") + 1] == "/in/talk.wav"
    assert "libmp3lame" in cmd
    assert cmd[cmd.index("-progress") + 1] == "pipe:1"
    assert cmd[-1] == "/tmp/out.mp3"


def test_anything_else_is_encoded_into_a_temporary_file_outside_the_recordings(tmp_path):
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    audio = recordings / "sonorus-rec-1.wav"
    audio.write_bytes(b"RIFF")
    command, _ = _fake_ffmpeg(_ENCODES)

    with patch.object(audio_export, "_command", side_effect=command):
        mp3 = mp3_of(str(audio))

    assert mp3.temporary
    assert mp3.path.endswith(".mp3")
    assert Path(mp3.path).read_bytes() == b"mp3"
    assert Path(mp3.path).parent == Path(audio_export._temp_dir())
    assert recordings not in Path(mp3.path).parents
    assert sorted(p.name for p in recordings.iterdir()) == ["sonorus-rec-1.wav"]
    Path(mp3.path).unlink()


def test_a_failed_encoding_leaves_no_file(tmp_path):
    audio = tmp_path / "broken.wav"
    audio.write_bytes(b"nope")
    command, made = _fake_ffmpeg(_FAILS)

    with patch.object(audio_export, "_command", side_effect=command):
        with pytest.raises(AudioExportError, match="Invalid data found"):
            mp3_of(str(audio))

    assert not Path(made[0]).exists()


def test_without_ffmpeg_it_is_an_export_error(tmp_path):
    audio = _tone(tmp_path / "talk.wav")

    with patch.object(audio_export, "_ffmpeg", return_value=str(tmp_path / "no-ffmpeg")):
        with pytest.raises(AudioExportError, match="Could not run ffmpeg"):
            mp3_of(str(audio))

    assert list(Path(audio_export._temp_dir()).iterdir()) == []


@pytest.mark.parametrize("script", [_STALLS, _SILENT], ids=["reports-without-moving", "silent"])
def test_ffmpeg_without_progress_is_stopped_and_leaves_no_file(tmp_path, monkeypatch, script):
    audio = tmp_path / "talk.wav"
    audio.write_bytes(b"RIFF")
    command, made = _fake_ffmpeg(script)
    monkeypatch.setattr(audio_export, "STALL_SECONDS", 0.5)

    started = time.monotonic()
    with patch.object(audio_export, "_command", side_effect=command):
        with pytest.raises(AudioExportStalled, match="no progress for 0.5 s"):
            mp3_of(str(audio))

    assert time.monotonic() - started < 10
    assert not Path(made[0]).exists()


def test_a_stall_is_an_export_error():
    assert issubclass(AudioExportStalled, AudioExportError)


def test_a_slow_encoding_that_keeps_moving_is_not_stopped(tmp_path, monkeypatch):
    audio = tmp_path / "talk.wav"
    audio.write_bytes(b"RIFF")
    command, _ = _fake_ffmpeg(_SLOW)
    monkeypatch.setattr(audio_export, "STALL_SECONDS", 0.5)

    with patch.object(audio_export, "_command", side_effect=command):
        mp3 = mp3_of(str(audio))

    assert Path(mp3.path).read_bytes() == b"slow mp3"
    Path(mp3.path).unlink()


# ── remove_orphan_exports() ───────────────────────────────────────────────────

def test_the_temporary_files_of_each_data_folder_have_a_prefix_of_their_own(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path / "dev")
    dev = audio_export._prefix()
    monkeypatch.setattr(config, "DATA_DIR", tmp_path / "packaged")
    packaged = audio_export._prefix()
    assert dev.startswith("sonorus-export-")
    assert packaged.startswith("sonorus-export-")
    assert dev != packaged


def test_remove_orphan_exports_takes_only_the_files_of_this_backend(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path / "data")
    temp = Path(audio_export._temp_dir())
    ours = [temp / f"{audio_export._prefix()}{name}.mp3" for name in ("a1b2c3", "zz9")]
    # Another backend's export (dev and packaged run side by side), live
    # recording tracks and anything else in the temp folder stay.
    others = [temp / "sonorus-export-0123456789ab-x1.mp3", temp / "sonorus-sys-1.wav",
              temp / "unrelated.mp3", temp / f"{audio_export._prefix()}notes.txt"]
    for f in ours + others:
        f.write_bytes(b"x")

    assert remove_orphan_exports() == 2

    assert not any(f.exists() for f in ours)
    assert all(f.exists() for f in others)


def test_an_export_names_its_file_with_the_prefix_of_this_backend(tmp_path):
    command, _ = _fake_ffmpeg(_ENCODES)
    audio = tmp_path / "talk.wav"
    audio.write_bytes(b"RIFF")

    with patch.object(audio_export, "_command", side_effect=command):
        mp3 = mp3_of(str(audio))

    assert Path(mp3.path).name.startswith(audio_export._prefix())
    assert remove_orphan_exports() == 1
    assert not Path(mp3.path).exists()


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")
def test_the_real_ffmpeg_makes_an_mp3(tmp_path):
    mp3 = mp3_of(str(_tone(tmp_path / "talk.wav")))
    try:
        data = Path(mp3.path).read_bytes()
        # An ID3 tag or an MPEG frame sync.
        assert data[:3] == b"ID3" or data[0] == 0xFF
    finally:
        Path(mp3.path).unlink()
