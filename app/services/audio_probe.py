"""A quick read of a job's audio before any model loads.

Loading Whisper takes from seconds to minutes; a file ffmpeg cannot read, or
one without sound, would fail only after that. ffmpeg decodes the first
second of the first audio stream and throws it away.
"""
import subprocess

_PROBE_SECONDS = 1
_TIMEOUT = 60  # seconds; a slow disk or network share, never a long decode


class AudioUnreadableError(Exception):
    """The audio of a job cannot be read: damaged, not audio at all, without
    a sound track, or gone. The message is ffmpeg's reason, for the log."""

    job_error_code = "audio_unreadable"


def _ffmpeg() -> str:
    return "ffmpeg"


def probe_audio(audio_path: str) -> None:
    """Raise AudioUnreadableError unless ffmpeg can decode the start of the
    file's sound. Without ffmpeg (OSError) the file is not to blame: that
    error is raised as it is."""
    cmd = [_ffmpeg(), "-v", "error", "-nostdin", "-i", audio_path,
           "-map", "0:a:0", "-t", str(_PROBE_SECONDS), "-f", "null", "-"]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=_TIMEOUT)
    except subprocess.TimeoutExpired as exc:
        raise AudioUnreadableError(f"ffmpeg could not read the file in {_TIMEOUT} s") from exc
    if proc.returncode != 0:
        lines = proc.stderr.decode(errors="replace").strip().splitlines()
        raise AudioUnreadableError(lines[-1] if lines else f"ffmpeg exited with code {proc.returncode}")
