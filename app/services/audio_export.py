"""The audio of a recording as an mp3, for Export.

An mp3 is handed over as it is. Anything else, a live recording's wav or the
sound of an imported video, is encoded by ffmpeg into a temporary file outside
RECORDINGS_DIR, which the backend alone writes and never for an export.

The temporary file is named after the data folder, so that a backend killed
while encoding finds its leftover at the next start (remove_orphan_exports) and
leaves alone the export of another backend running at the same time (dev and
packaged data stay apart). ffmpeg that stops making progress is killed.
"""
import hashlib
import os
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import app.config as config
from app.logger import get_logger

log = get_logger("AudioExport")

# VBR around 190 kbit/s: speech and music alike come out clean.
_ENCODE = ["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2"]

# ffmpeg reports its progress twice a second and, encoding many times faster
# than real time, moves on in every report, however long the recording. A
# minute without it moving is ffmpeg stuck (on a file that cannot be read, a
# frozen process), not slow: the export fails rather than wait for ever. A
# minute and not less, so that a disk waking up or a busy machine does not cut
# off an encoding that would have finished.
STALL_SECONDS = 60.0
# The values of a report that tell the encoding moved: the time encoded so
# far and the bytes written.
_PROGRESS_KEYS = ("out_time_us", "total_size")


class AudioExportError(Exception):
    """The audio could not be made into an mp3."""


class AudioExportStalled(AudioExportError):
    """ffmpeg made no progress for STALL_SECONDS and was stopped."""


@dataclass(frozen=True)
class Mp3:
    path: str
    # A file made for this export, to delete once it is sent.
    temporary: bool


def _ffmpeg() -> str:
    return "ffmpeg"


def _temp_dir() -> str:
    return tempfile.gettempdir()


def _prefix() -> str:
    """The start of the name of this backend's temporary mp3s: one per data folder."""
    tag = hashlib.sha256(str(config.DATA_DIR).encode()).hexdigest()[:12]
    return f"sonorus-export-{tag}-"


def _command(audio_path: str, out: str) -> list[str]:
    return [_ffmpeg(), "-v", "error", "-nostdin", "-nostats", "-progress", "pipe:1", "-y",
            "-i", audio_path, *_ENCODE, out]


def remove_orphan_exports() -> int:
    """Delete the temporary mp3s this backend left in the temp folder when it
    was stopped while encoding. Run at start-up, before any export."""
    removed = 0
    for path in Path(_temp_dir()).glob(f"{_prefix()}*.mp3"):
        try:
            path.unlink()
            removed += 1
        except OSError as e:
            log.warning(f"Could not remove the leftover export {path}: {e}")
    if removed:
        log.info(f"Removed {removed} leftover mp3 export(s) from the temp folder")
    return removed


def _watch_progress(stdout, moved) -> None:
    """Call moved() each time a report of ffmpeg's -progress shows the
    encoding went on."""
    seen: dict[str, str] = {}
    for raw in stdout:
        key, _, value = raw.decode(errors="replace").strip().partition("=")
        if key in _PROGRESS_KEYS and seen.get(key) != value:
            seen[key] = value
            moved()


def _encode(audio_path: str, out: str) -> None:
    """Run ffmpeg into out; raises AudioExportError. Leaves out to the caller."""
    with tempfile.TemporaryFile() as stderr:
        try:
            proc = subprocess.Popen(_command(audio_path, out), stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=stderr)
        except OSError as e:
            raise AudioExportError(f"Could not run ffmpeg: {e}") from e
        last_move = [time.monotonic()]

        def moved():
            last_move[0] = time.monotonic()

        watcher = threading.Thread(target=_watch_progress, args=(proc.stdout, moved),
                                   name="mp3-export-progress", daemon=True)
        watcher.start()
        poll = min(1.0, STALL_SECONDS / 4)
        try:
            while True:
                try:
                    proc.wait(timeout=poll)
                    break
                except subprocess.TimeoutExpired:
                    if time.monotonic() - last_move[0] > STALL_SECONDS:
                        proc.kill()
                        proc.wait()
                        raise AudioExportStalled(
                            f"ffmpeg made no progress for {STALL_SECONDS:g} s on {audio_path}")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            watcher.join(timeout=5)
            proc.stdout.close()
        if proc.returncode != 0:
            stderr.seek(0)
            lines = stderr.read().decode(errors="replace").strip().splitlines()
            raise AudioExportError(f"ffmpeg could not encode {audio_path}: {lines[-1] if lines else proc.returncode}")


def mp3_of(audio_path: str) -> Mp3:
    """The recording's audio as an mp3 file. Raises AudioExportError when
    ffmpeg is missing or cannot encode it, AudioExportStalled when it stops
    making progress; no temporary file is left then."""
    if Path(audio_path).suffix.lower() == ".mp3":
        return Mp3(audio_path, temporary=False)
    fd, out = tempfile.mkstemp(prefix=_prefix(), suffix=".mp3", dir=_temp_dir())
    os.close(fd)
    try:
        _encode(audio_path, out)
    except BaseException:
        Path(out).unlink(missing_ok=True)
        raise
    log.info(f"Encoded {audio_path} as mp3 for export")
    return Mp3(out, temporary=True)
