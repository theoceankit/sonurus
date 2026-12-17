"""Tests for app/services/audio_export.py — the audio of a recording as an mp3."""
import shutil
import subprocess
import wave
from pathlib import Path
from unittest.mock import patch

import pytest

import app.config as config
from app.services import audio_export
from app.services.audio_export import AudioExportError, mp3_of, remove_orphan_exports


def _tone(path: Path, seconds: float = 0.5) -> Path:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\x00\x10" * int(16000 * seconds))
    return path


def test_an_mp3_is_handed_over_as_it_is(tmp_path):
    audio = tmp_path / "talk.MP3"
    audio.write_bytes(b"ID3 not really")

    with patch.object(subprocess, "run") as run:
        mp3 = mp3_of(str(audio))

    run.assert_not_called()
    assert mp3.path == str(audio)
    assert not mp3.temporary


def test_anything_else_is_encoded_into_a_temporary_file_outside_the_recordings(tmp_path):
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    audio = recordings / "sonorus-rec-1.wav"
    audio.write_bytes(b"RIFF")

    def encode(cmd, **_):
        Path(cmd[-1]).write_bytes(b"mp3")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with patch.object(subprocess, "run", side_effect=encode) as run:
        mp3 = mp3_of(str(audio))

    cmd = run.call_args.args[0]
    assert cmd[cmd.index("-i") + 1] == str(audio)
    assert "libmp3lame" in cmd
    assert mp3.temporary
    assert mp3.path.endswith(".mp3")
    assert Path(mp3.path).read_bytes() == b"mp3"
    assert recordings not in Path(mp3.path).parents
    assert sorted(p.name for p in recordings.iterdir()) == ["sonorus-rec-1.wav"]
    Path(mp3.path).unlink()


def test_a_failed_encoding_leaves_no_file(tmp_path):
    audio = tmp_path / "broken.wav"
    audio.write_bytes(b"nope")
    made = []

    def fail(cmd, **_):
        made.append(cmd[-1])
        Path(cmd[-1]).write_bytes(b"half")
        return subprocess.CompletedProcess(cmd, 1, b"", b"some line\nInvalid data found\n")

    with patch.object(subprocess, "run", side_effect=fail):
        with pytest.raises(AudioExportError, match="Invalid data found"):
            mp3_of(str(audio))

    assert not Path(made[0]).exists()


def test_without_ffmpeg_it_is_an_export_error(tmp_path):
    audio = _tone(tmp_path / "talk.wav")

    with patch.object(audio_export, "_ffmpeg", return_value=str(tmp_path / "no-ffmpeg")):
        with pytest.raises(AudioExportError, match="Could not run ffmpeg"):
            mp3_of(str(audio))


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
    audio = tmp_path / "talk.wav"
    audio.write_bytes(b"RIFF")

    def encode(cmd, **_):
        Path(cmd[-1]).write_bytes(b"mp3")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with patch.object(subprocess, "run", side_effect=encode):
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
