"""The audio of a recording as an mp3, for Export.

An mp3 is handed over as it is. Anything else, a live recording's wav or the
sound of an imported video, is encoded by ffmpeg into a temporary file outside
RECORDINGS_DIR, which the backend alone writes and never for an export.
"""
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from app.logger import get_logger

log = get_logger("AudioExport")

# VBR around 190 kbit/s: speech and music alike come out clean.
_ENCODE = ["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2"]


class AudioExportError(Exception):
    """The audio could not be made into an mp3."""


@dataclass(frozen=True)
class Mp3:
    path: str
    # A file made for this export, to delete once it is sent.
    temporary: bool


def _ffmpeg() -> str:
    return "ffmpeg"


def mp3_of(audio_path: str) -> Mp3:
    """The recording's audio as an mp3 file. Raises AudioExportError when
    ffmpeg is missing or cannot encode it."""
    if Path(audio_path).suffix.lower() == ".mp3":
        return Mp3(audio_path, temporary=False)
    fd, out = tempfile.mkstemp(prefix="sonorus-export-", suffix=".mp3")
    os.close(fd)
    cmd = [_ffmpeg(), "-v", "error", "-nostdin", "-y", "-i", audio_path, *_ENCODE, out]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    except OSError as e:
        Path(out).unlink(missing_ok=True)
        raise AudioExportError(f"Could not run ffmpeg: {e}") from e
    if proc.returncode != 0:
        Path(out).unlink(missing_ok=True)
        lines = proc.stderr.decode(errors="replace").strip().splitlines()
        raise AudioExportError(f"ffmpeg could not encode {audio_path}: {lines[-1] if lines else proc.returncode}")
    log.info(f"Encoded {audio_path} as mp3 for export")
    return Mp3(out, temporary=True)
