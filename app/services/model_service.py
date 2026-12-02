import fnmatch
import multiprocessing
import shutil
import threading
from asyncio import CancelledError
from pathlib import Path

import huggingface_hub
from huggingface_hub import constants as hf_constants
from huggingface_hub import file_download as hf_file_download

from app.logger import get_logger

log = get_logger("ModelService")

WHISPER_CATALOG = {
    "tiny":     {"hf_repo": "Systran/faster-whisper-tiny",     "size_bytes": 41_000_000,    "name": "Whisper Tiny",     "size": "39 MB",   "speed": "~10× realtime", "kind": "whisper"},
    "base":     {"hf_repo": "Systran/faster-whisper-base",     "size_bytes": 78_000_000,    "name": "Whisper Base",     "size": "74 MB",   "speed": "~7× realtime",  "kind": "whisper"},
    "small":    {"hf_repo": "Systran/faster-whisper-small",    "size_bytes": 256_000_000,   "name": "Whisper Small",    "size": "244 MB",  "speed": "~4× realtime",  "kind": "whisper"},
    "medium":   {"hf_repo": "Systran/faster-whisper-medium",   "size_bytes": 807_000_000,   "name": "Whisper Medium",   "size": "769 MB",  "speed": "~2× realtime",  "kind": "whisper"},
    "large-v3": {"hf_repo": "Systran/faster-whisper-large-v3", "size_bytes": 1_630_000_000, "name": "Whisper Large v3", "size": "1.55 GB", "speed": "~1× realtime",  "kind": "whisper"},
}

# whisperx uses pyannote/speaker-diarization-community-1 by default (single repo
# with segmentation and embedding stored as subfolders — no separate sub-repos).
# EmbeddingService reads the same embedding subfolder (WeSpeaker), so this repo
# is all speaker separation and speaker memory need. size_bytes: all its files,
# 2026-11-14.
DIARIZATION_CATALOG = {
    "diarize": {
        "hf_repos": [
            "pyannote/speaker-diarization-community-1",
        ],
        "size_bytes": 33_700_000,
        "name": "Pyannote Community 1", "size": "34 MB", "speed": "—", "kind": "diarization",
    },
}

# size_bytes: the files an alignment download takes (_alignment_files), from the
# Hub on 2026-11-13 (en, es, de, fr, it on 2026-11-17). GET /models gives it to
# the UI as text (_size_text).
#
# Every language is a Hub repo the job loads with model_name, never WhisperX's
# default: for en, fr, de, es and it that default is a torchaudio bundle, which
# torch.hub downloads from download.pytorch.org in the middle of a job. The repos
# below are the same checkpoints (fairseq wav2vec2 base 960h, and the VoxPopuli
# base 10k models fine-tuned per language): the same emissions on the same audio,
# except k, w and ü in Spanish, which the torchaudio bundle labels one row off.
ALIGNMENT_CATALOG = {
    "en": {"hf_repo": "facebook/wav2vec2-base-960h",                         "size_bytes": 377_610_000},
    "ru": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-russian",       "size_bytes": 1_262_000_000},
    "es": {"hf_repo": "facebook/wav2vec2-base-10k-voxpopuli-ft-es",          "size_bytes": 377_696_000},
    "de": {"hf_repo": "facebook/wav2vec2-base-10k-voxpopuli-ft-de",          "size_bytes": 377_687_000},
    "fr": {"hf_repo": "facebook/wav2vec2-base-10k-voxpopuli-ft-fr",          "size_bytes": 377_718_000},
    "it": {"hf_repo": "facebook/wav2vec2-base-10k-voxpopuli-ft-it",          "size_bytes": 377_699_000},
    "zh": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn", "size_bytes": 1_276_000_000},
    "ja": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-japanese",      "size_bytes": 1_272_000_000},
    "ko": {"hf_repo": "kresnik/wav2vec2-large-xlsr-korean",                  "size_bytes": 1_267_000_000},
    "uk": {"hf_repo": "Yehor/wav2vec2-xls-r-300m-uk-with-small-lm",         "size_bytes": 1_262_000_000},
    "pt": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-portuguese",    "size_bytes": 1_262_000_000},
    "ar": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-arabic",        "size_bytes": 1_262_000_000},
    "nl": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-dutch",         "size_bytes": 1_262_000_000},
    "pl": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-polish",        "size_bytes": 1_262_000_000},
    "hi": {"hf_repo": "theainerd/Wav2Vec2-large-xlsr-hindi",                 "size_bytes": 1_262_000_000},
    "cs": {"hf_repo": "comodoro/wav2vec2-xls-r-300m-cs-250",                "size_bytes": 1_262_000_000},
    "tr": {"hf_repo": "mpoyraz/wav2vec2-xls-r-300m-cv7-turkish",            "size_bytes": 1_262_000_000},
    "hu": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-hungarian",     "size_bytes": 1_262_000_000},
    "fi": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-finnish",       "size_bytes": 1_262_000_000},
    "fa": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-persian",       "size_bytes": 1_262_000_000},
    "el": {"hf_repo": "jonatasgrosman/wav2vec2-large-xlsr-53-greek",         "size_bytes": 1_262_000_000},
    "da": {"hf_repo": "saattrupdan/wav2vec2-xls-r-300m-ftspeech",           "size_bytes": 1_262_000_000},
    "he": {"hf_repo": "imvladikon/wav2vec2-xls-r-300m-hebrew",              "size_bytes": 1_262_000_000},
    "vi": {"hf_repo": "nguyenvulebinh/wav2vec2-base-vi-vlsp2020",            "size_bytes": 385_000_000},
    "ur": {"hf_repo": "kingabzpro/wav2vec2-large-xls-r-300m-Urdu",          "size_bytes": 1_262_000_000},
    "te": {"hf_repo": "anuragshas/wav2vec2-large-xlsr-53-telugu",            "size_bytes": 1_262_000_000},
    "ca": {"hf_repo": "softcatala/wav2vec2-large-xlsr-catala",               "size_bytes": 1_262_000_000},
    "ml": {"hf_repo": "gvs/wav2vec2-large-xlsr-malayalam",                   "size_bytes": 1_262_000_000},
    "no": {"hf_repo": "NbAiLab/nb-wav2vec2-1b-bokmaal-v2",                  "size_bytes": 3_850_000_000},
    "nn": {"hf_repo": "NbAiLab/nb-wav2vec2-1b-nynorsk",                     "size_bytes": 3_850_000_000},
    "sk": {"hf_repo": "comodoro/wav2vec2-xls-r-300m-sk-cv8",               "size_bytes": 1_262_000_000},
    "sl": {"hf_repo": "anton-l/wav2vec2-large-xlsr-53-slovenian",            "size_bytes": 1_262_000_000},
    "hr": {"hf_repo": "classla/wav2vec2-xls-r-parlaspeech-hr",              "size_bytes": 1_262_000_000},
    "ro": {"hf_repo": "gigant/romanian-wav2vec2",                            "size_bytes": 1_262_000_000},
    "eu": {"hf_repo": "stefan-it/wav2vec2-large-xlsr-53-basque",             "size_bytes": 1_262_000_000},
    "gl": {"hf_repo": "ifrz/wav2vec2-large-xlsr-galician",                  "size_bytes": 1_262_000_000},
    "ka": {"hf_repo": "xsway/wav2vec2-large-xlsr-georgian",                  "size_bytes": 1_262_000_000},
    "lv": {"hf_repo": "jimregan/wav2vec2-large-xlsr-latvian-cv",             "size_bytes": 1_262_000_000},
    "tl": {"hf_repo": "Khalsuu/filipino-wav2vec2-l-xls-r-300m-official",    "size_bytes": 1_262_000_000},
    "sv": {"hf_repo": "KBLab/wav2vec2-large-voxrex-swedish",                "size_bytes": 1_262_000_000},
}

# Files to download per Whisper model (matches faster-whisper's allow_patterns).
_WHISPER_ALLOW_PATTERNS = [
    "config.json",
    "preprocessor_config.json",
    "model.bin",
    "tokenizer.json",
    "vocabulary.*",
]

# What WhisperX loads of an alignment model (Wav2Vec2Processor and
# Wav2Vec2ForCTC), besides one weights file; not every repo has all of them.
# The repos also hold Flax weights, KenLM language models, optimizer states
# and evaluation logs, often more than the model itself.
_ALIGNMENT_FILES = [
    "config.json",
    "preprocessor_config.json",
    "vocab.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "added_tokens.json",
]
# transformers loads safetensors first when a repo has both formats.
_ALIGNMENT_WEIGHTS = ["model.safetensors", "pytorch_model.bin"]


# Present in a repo cache dir while a download is in progress. huggingface_hub
# writes refs/main before fetching any file, so refs/main alone does not mean
# the model is complete; an interrupted download leaves this marker behind.
_DOWNLOAD_MARKER = ".sonorus-downloading"

# Each snapshot_download runs in a child process so that cancelling can stop the
# transfer mid-file (a thread cannot be interrupted). Tests switch this off to
# patch huggingface_hub.snapshot_download in-process.
RUN_DOWNLOADS_IN_SUBPROCESS = True


# ---------------------------------------------------------------------------
# Module-level helpers
# ---------------------------------------------------------------------------

def _is_repo_complete(cache_dir: Path) -> bool:
    if not (cache_dir / "refs" / "main").exists():
        return False
    if (cache_dir / _DOWNLOAD_MARKER).exists():
        return False
    blobs = cache_dir / "blobs"
    return not (blobs.is_dir() and any(blobs.glob("*.incomplete")))


def _size_text(size_bytes: int) -> str:
    """A download size as the UI shows it: ~1.3 GB, ~385 MB."""
    if size_bytes >= 1_000_000_000:
        return f"~{size_bytes / 1e9:.1f} GB"
    return f"~{round(size_bytes / 1e6)} MB"


def _alignment_files(repo_files) -> list[str]:
    """The files of an alignment repo to download: what WhisperX loads, and one
    weights file. A repo without weights cannot align, so its download fails."""
    files = set(repo_files)
    weights = next((name for name in _ALIGNMENT_WEIGHTS if name in files), None)
    if weights is None:
        raise ModelDownloadError("failed", "The repository has no model weights.")
    return [name for name in _ALIGNMENT_FILES if name in files] + [weights]


def _snapshot(kwargs: dict) -> None:
    kwargs = dict(kwargs)
    repo_id = kwargs.pop("repo_id")
    # Plain HTTP unless asked for Xet. hf_xet fetches a file's chunks in parallel
    # and writes them in large bursts, so the bytes on disk the progress bar is
    # polled from stand still and then jump; a plain download grows steadily and
    # resumes from a partial blob. huggingface_hub reads the switch at each file,
    # and this runs in the download's own child process.
    hf_constants.HF_HUB_DISABLE_XET = not kwargs.pop("use_xet", False)
    if kwargs.pop("alignment", False):
        # Listed here, in the download's own process, so that a listing that fails
        # is reported and cancelled like the download itself.
        kwargs["allow_patterns"] = _alignment_files(
            huggingface_hub.list_repo_files(repo_id, token=kwargs.get("token")))
    # huggingface_hub caches "symlinks supported" as True *before* testing them,
    # so the other download threads read that early True and call os.symlink —
    # WinError 1314 on Windows without the symlink privilege. Settle the answer
    # for the repo folder (the key _create_symlink looks up) before the threads start.
    repo_folder = Path(kwargs["cache_dir"]) / ("models--" + repo_id.replace("/", "--"))
    hf_file_download.are_symlinks_supported(repo_folder)
    huggingface_hub.snapshot_download(repo_id, **kwargs)


class ModelDownloadError(RuntimeError):
    """A download that failed. `code` says why, for the interface to say in its own
    words: no_token, no_access, network or failed. The message is the exception's.
    `server_refusal` is whether the Hub's server refused it (see is_server_refusal)."""

    def __init__(self, code: str, message: str, server_refusal: bool = False):
        super().__init__(message)
        self.code = code
        self.server_refusal = server_refusal


# By class name, as huggingface_hub raises its own, requests' (and in newer versions
# httpx') errors; the tests replace huggingface_hub, so isinstance cannot be used.
_NETWORK_ERRORS = {
    "LocalEntryNotFoundError",  # offline, and the files are not in the cache
    "OfflineModeIsEnabled", "ConnectionError", "Timeout", "TimeoutError",
    "ConnectError", "TimeoutException",
}


def download_error_code(exc: BaseException) -> str:
    """Why a snapshot download failed. A 401 is a missing or invalid token (the Hub
    says 401 for a gated repo asked without one); a 403 or a gated repo otherwise is
    a token without access to the model."""
    names = {cls.__name__ for cls in type(exc).__mro__}
    if names & _NETWORK_ERRORS:
        return "network"
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status == 401:
        return "no_token"
    if status == 403 or "GatedRepoError" in names:
        return "no_access"
    return "failed"


def is_server_refusal(exc: BaseException) -> bool:
    """Whether the Hub's server answered the download with an HTTP error other than
    one about the token or access to the model: the case where a plain download is
    retried through Xet. A failure of the user's network is not one."""
    if download_error_code(exc) != "failed":
        return False
    status = getattr(getattr(exc, "response", None), "status_code", None)
    return isinstance(status, int) and status >= 400


def _snapshot_worker(kwargs: dict, conn) -> None:
    """Child-process entry point: run snapshot_download and report the outcome."""
    try:
        _snapshot(kwargs)
        conn.send(("ok",))
    except BaseException as exc:
        conn.send(("error", type(exc).__name__, str(exc), download_error_code(exc), is_server_refusal(exc)))


def _run_download(kwargs: dict, cancel_event=None, worker=_snapshot_worker,
                  in_subprocess: bool | None = None) -> None:
    """Run snapshot_download(**kwargs); raise CancelledError as soon as cancel_event is set."""
    if in_subprocess is None:
        in_subprocess = RUN_DOWNLOADS_IN_SUBPROCESS
    if cancel_event is not None and cancel_event.is_set():
        raise CancelledError()

    if not in_subprocess:
        try:
            _snapshot(kwargs)
        except Exception as exc:
            raise ModelDownloadError(download_error_code(exc), f"{type(exc).__name__}: {exc}",
                                     is_server_refusal(exc)) from exc
        if cancel_event is not None and cancel_event.is_set():
            raise CancelledError()
        return

    ctx = multiprocessing.get_context("spawn")
    recv_conn, send_conn = ctx.Pipe(duplex=False)
    proc = ctx.Process(target=worker, args=(kwargs, send_conn), daemon=True)
    proc.start()
    send_conn.close()
    try:
        while proc.is_alive():
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                proc.join(timeout=5)
                if proc.is_alive():
                    proc.kill()
                    proc.join()
                raise CancelledError()
            proc.join(timeout=0.2)
        try:
            result = recv_conn.recv() if recv_conn.poll() else None
        except EOFError:  # child died without reporting
            result = None
    finally:
        recv_conn.close()

    if result is None:
        raise RuntimeError(f"Download process exited unexpectedly (code {proc.exitcode})")
    if result[0] == "error":
        # A worker that sends no code (the stand-ins of the tests) failed for no known reason.
        code = result[3] if len(result) > 3 else "failed"
        refusal = result[4] if len(result) > 4 else False
        raise ModelDownloadError(code, f"{result[1]}: {result[2]}", refusal)

def _matches_allow_patterns(filename: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(filename, p) for p in patterns)


def _count_cache_bytes(dirs: list[Path]) -> int:
    """Sum bytes of all real files (blobs + incomplete temp files) in the given dirs.

    Skips symlinks so the snapshots/ directory doesn't double-count blobs.
    Uses try/except per file to survive race conditions during active downloads.
    """
    total = 0
    for d in dirs:
        if not d.exists():
            continue
        for f in d.rglob("*"):
            try:
                if f.is_file() and not f.is_symlink():
                    total += f.stat().st_size
            except OSError:
                pass
    return total


def _poll_and_emit(
    dirs: list[Path],
    get_total_bytes,
    on_progress,
    stop_event: threading.Event,
    cancel_event: threading.Event,
    interval: float = 1.0,
) -> None:
    """Background thread: poll filesystem bytes and push progress events.

    get_total_bytes is called once on first tick (inside this thread) to avoid
    blocking the caller with network I/O before the download even starts.
    """
    total_bytes = get_total_bytes()
    shown = 0.0
    while not stop_event.is_set() and not cancel_event.is_set():
        downloaded = _count_cache_bytes(dirs)
        pct = min(99.0, downloaded / total_bytes * 100) if total_bytes > 0 else 0.0
        # Never back: a download retried through Xet first removes its partial blob.
        shown = max(shown, round(pct, 1))
        on_progress({"type": "progress", "pct": shown})
        stop_event.wait(interval)


# ---------------------------------------------------------------------------
# ModelService
# ---------------------------------------------------------------------------

class ModelService:
    def __init__(self, models_dir: Path, hf_models_dir: Path | None = None, alignment_models_dir: Path | None = None):
        self._models_dir = models_dir
        self._hf_models_dir = hf_models_dir if hf_models_dir is not None else models_dir.parent / "hf"
        self._alignment_models_dir = alignment_models_dir if alignment_models_dir is not None else models_dir.parent / "alignment"

    def _cache_dir(self, model_id: str) -> Path:
        hf_repo = WHISPER_CATALOG[model_id]["hf_repo"]
        return self._models_dir / ("models--" + hf_repo.replace("/", "--"))

    def _hf_cache_dir(self, hf_repo: str) -> Path:
        return self._hf_models_dir / ("models--" + hf_repo.replace("/", "--"))

    def _alignment_dir(self, hf_repo: str) -> Path:
        return self._alignment_models_dir / ("models--" + hf_repo.replace("/", "--"))

    def is_installed(self, model_id: str) -> bool:
        if model_id in WHISPER_CATALOG:
            return _is_repo_complete(self._cache_dir(model_id))
        if model_id in DIARIZATION_CATALOG:
            return all(
                _is_repo_complete(self._hf_cache_dir(repo))
                for repo in DIARIZATION_CATALOG[model_id]["hf_repos"]
            )
        if model_id in ALIGNMENT_CATALOG:
            hf_repo = ALIGNMENT_CATALOG[model_id]["hf_repo"]
            return _is_repo_complete(self._alignment_dir(hf_repo))
        raise ValueError(f"Unknown model_id: {model_id!r}")

    @staticmethod
    def _download_repo(cache_dir: Path, kwargs: dict, cancel_event) -> None:
        """Download one repo; its marker is removed only after a successful download.
        A snapshot that returns without every file is a failed download: offline,
        huggingface_hub returns the cached snapshot of an interrupted earlier one."""
        cache_dir.mkdir(parents=True, exist_ok=True)
        marker = cache_dir / _DOWNLOAD_MARKER
        marker.touch()
        try:
            _run_download({**kwargs, "use_xet": False}, cancel_event)
        except ModelDownloadError as exc:
            # The Hub may stop serving plain downloads of repos stored in Xet: retry
            # through Xet once. Its partial blobs go first, as what hf_xet makes of a
            # partial file written by a plain download is not known.
            if not exc.server_refusal:
                raise
            log.warning("Plain download of %s refused (%s), retrying through Xet", kwargs["repo_id"], exc)
            for partial in (cache_dir / "blobs").glob("*.incomplete"):
                partial.unlink(missing_ok=True)
            _run_download({**kwargs, "use_xet": True}, cancel_event)
        marker.unlink(missing_ok=True)
        if not _is_repo_complete(cache_dir):
            raise ModelDownloadError("failed", f"The download of {kwargs['repo_id']} did not finish.")

    def list_models(self) -> list[dict]:
        result = []
        for mid, entry in WHISPER_CATALOG.items():
            result.append({
                "id": mid, "installed": self.is_installed(mid),
                "name": entry["name"], "size": entry["size"],
                "speed": entry["speed"], "kind": entry["kind"],
            })
        for mid, entry in DIARIZATION_CATALOG.items():
            result.append({
                "id": mid, "installed": self.is_installed(mid),
                "name": entry["name"], "size": entry["size"],
                "speed": entry["speed"], "kind": entry["kind"],
            })
        for mid, entry in ALIGNMENT_CATALOG.items():
            result.append({
                "id": mid, "installed": self.is_installed(mid),
                "size": _size_text(entry["size_bytes"]), "kind": "alignment",
            })
        return result

    def delete_model(self, model_id: str) -> None:
        if model_id in WHISPER_CATALOG:
            cache = self._cache_dir(model_id)
            if not cache.exists():
                raise FileNotFoundError(f"Model cache directory not found: {cache}")
            shutil.rmtree(cache)
        elif model_id in DIARIZATION_CATALOG:
            if not self.is_installed(model_id):
                raise FileNotFoundError(f"Diarization model '{model_id}' is not installed")
            for repo in DIARIZATION_CATALOG[model_id]["hf_repos"]:
                cache = self._hf_cache_dir(repo)
                if cache.exists():
                    shutil.rmtree(cache)
        elif model_id in ALIGNMENT_CATALOG:
            hf_repo = ALIGNMENT_CATALOG[model_id]["hf_repo"]
            cache = self._alignment_dir(hf_repo)
            if not cache.exists():
                raise FileNotFoundError(f"Alignment model '{model_id}' is not installed")
            shutil.rmtree(cache)
        else:
            raise ValueError(f"Unknown model_id: {model_id!r}")

    def _get_total_bytes(self, model_id: str, token: str | bool = False) -> int:
        """Query HF Hub API for the total expected download size, with the
        download's token (False: no credentials at all).

        Falls back to the catalog's size_bytes estimate if the API call fails.
        For Whisper models, only counts files matching _WHISPER_ALLOW_PATTERNS.
        """
        try:
            if model_id in WHISPER_CATALOG:
                entry = WHISPER_CATALOG[model_id]
                info = huggingface_hub.model_info(
                    entry["hf_repo"],
                    files_metadata=True,
                    token=token,
                )
                return sum(
                    s.size for s in info.siblings
                    if s.size and _matches_allow_patterns(s.rfilename, _WHISPER_ALLOW_PATTERNS)
                )
            if model_id in ALIGNMENT_CATALOG:
                hf_repo = ALIGNMENT_CATALOG[model_id]["hf_repo"]
                info = huggingface_hub.model_info(hf_repo, files_metadata=True, token=token)
                wanted = set(_alignment_files(s.rfilename for s in info.siblings))
                return sum(s.size for s in info.siblings if s.size and s.rfilename in wanted)
        except Exception:
            pass
        if model_id in DIARIZATION_CATALOG:
            total = 0
            for repo in DIARIZATION_CATALOG[model_id]["hf_repos"]:
                try:
                    info = huggingface_hub.model_info(
                        repo,
                        files_metadata=True,
                        token=token,
                    )
                    total += sum(s.size for s in info.siblings if s.size)
                except Exception:
                    break
            if total > 0:
                return total
        # Fallback to catalog estimate
        if model_id in WHISPER_CATALOG:
            return WHISPER_CATALOG[model_id]["size_bytes"]
        if model_id in DIARIZATION_CATALOG:
            return DIARIZATION_CATALOG[model_id]["size_bytes"]
        if model_id in ALIGNMENT_CATALOG:
            return ALIGNMENT_CATALOG[model_id]["size_bytes"]
        return 0

    def _start_poller(
        self,
        dirs: list[Path],
        model_id: str,
        on_progress,
        cancel_event,
        token: str | bool,
    ) -> tuple[threading.Event | None, threading.Thread | None]:
        """Start a background progress-polling thread. Returns (stop_event, thread) or (None, None)."""
        if on_progress is None:
            return None, None
        stop = threading.Event()
        _cancel = cancel_event if cancel_event is not None else threading.Event()
        t = threading.Thread(
            target=_poll_and_emit,
            args=(dirs, lambda: self._get_total_bytes(model_id, token), on_progress, stop, _cancel),
            daemon=True,
        )
        t.start()
        return stop, t

    @staticmethod
    def _stop_poller(stop: threading.Event | None, t: threading.Thread | None) -> None:
        if stop is not None:
            stop.set()
        if t is not None:
            t.join(timeout=2)

    def download_model(self, model_id: str, cancel_event=None, on_progress=None, hf_token: str | None = None) -> None:
        # Only the token of the request. False, not None: huggingface_hub would
        # otherwise fall back to a token in the environment or a saved login.
        token = hf_token or False

        if model_id in WHISPER_CATALOG:
            stop, poller = self._start_poller(
                dirs=[self._cache_dir(model_id)],
                model_id=model_id,
                on_progress=on_progress,
                cancel_event=cancel_event,
                token=token,
            )
            try:
                self._download_repo(self._cache_dir(model_id), dict(
                    repo_id=WHISPER_CATALOG[model_id]["hf_repo"],
                    cache_dir=str(self._models_dir),
                    token=token,
                    allow_patterns=_WHISPER_ALLOW_PATTERNS,
                ), cancel_event)
            finally:
                self._stop_poller(stop, poller)

        elif model_id in DIARIZATION_CATALOG:
            dirs = [self._hf_cache_dir(repo) for repo in DIARIZATION_CATALOG[model_id]["hf_repos"]]
            stop, poller = self._start_poller(
                dirs=dirs,
                model_id=model_id,
                on_progress=on_progress,
                cancel_event=cancel_event,
                token=token,
            )
            try:
                for repo in DIARIZATION_CATALOG[model_id]["hf_repos"]:
                    self._download_repo(self._hf_cache_dir(repo), dict(
                        repo_id=repo,
                        cache_dir=str(self._hf_models_dir),
                        token=token,
                    ), cancel_event)
            finally:
                self._stop_poller(stop, poller)

        elif model_id in ALIGNMENT_CATALOG:
            hf_repo = ALIGNMENT_CATALOG[model_id]["hf_repo"]
            dirs = [self._alignment_dir(hf_repo)]
            stop, poller = self._start_poller(
                dirs=dirs,
                model_id=model_id,
                on_progress=on_progress,
                cancel_event=cancel_event,
                token=token,
            )
            try:
                self._download_repo(self._alignment_dir(hf_repo), dict(
                    repo_id=hf_repo,
                    cache_dir=str(self._alignment_models_dir),
                    token=token,
                    alignment=True,
                ), cancel_event)
            finally:
                self._stop_poller(stop, poller)

        else:
            raise ValueError(f"Unknown model_id: {model_id!r}")


class ModelNotInstalledError(RuntimeError):
    """A job's Whisper model or the diarization model is not installed.
    `code` is the job's error_code: whisper_model_missing or
    diarization_model_missing."""

    def __init__(self, code: str, model_id: str):
        self.code = code
        self.job_error_code = code
        self.model_id = model_id
        if code == "whisper_model_missing":
            message = f'Whisper model "{model_id}" is not installed. Download it in Settings.'
        else:
            message = "Diarization model is not installed. Download it in Settings."
        super().__init__(message)


class WhisperModelUnknownError(Exception):
    """A job's Whisper model is not in WHISPER_CATALOG: a typo of a client, a
    model of another catalog, or one a later version no longer has. Nothing
    can be downloaded; another model has to be chosen."""

    job_error_code = "whisper_model_unknown"

    def __init__(self, model_id: str) -> None:
        self.model_id = model_id
        super().__init__(
            f'Whisper model "{model_id}" is not available. Choose another model in Transcription settings.'
        )


def require_whisper_model(model_id: str) -> None:
    """Raise WhisperModelUnknownError unless model_id is a Whisper model.
    is_installed() takes any catalog's id, so "en" would pass there."""
    if model_id not in WHISPER_CATALOG:
        raise WhisperModelUnknownError(model_id)


class AlignmentModelMissingError(Exception):
    """The alignment model a language needs is not installed. Raised before a
    job starts (its explicit language) and inside transcribe() (the detected
    one). Carries the ISO language code so the caller can surface a targeted
    download prompt."""

    job_error_code = "alignment_model_missing"

    def __init__(self, language: str) -> None:
        self.language = language
        super().__init__(
            f'Alignment model for language "{language}" is not installed. '
            "Download it in Settings → Alignment Models."
        )


class LanguageNotSupportedError(Exception):
    """No alignment model exists for the language (it is not in
    ALIGNMENT_CATALOG), so it cannot be transcribed: there is nothing to
    download. Raised before a job starts (its explicit language) and as soon
    as Whisper detects the language. Carries the ISO language code."""

    job_error_code = "language_not_supported"

    def __init__(self, language: str) -> None:
        self.language = language
        super().__init__(
            f'Language "{language}" has no alignment model and cannot be transcribed. '
            "If it was detected wrongly, choose the recording's language in Transcription settings."
        )


def require_language(language: str | None) -> None:
    """Raise LanguageNotSupportedError for a language outside the alignment
    catalog, a code Whisper does not know included. None = auto-detect."""
    if language is not None and language not in ALIGNMENT_CATALOG:
        raise LanguageNotSupportedError(language)


def require_alignment(service: ModelService, language: str) -> None:
    """Raise LanguageNotSupportedError / AlignmentModelMissingError unless the
    alignment model of the language is installed."""
    require_language(language)
    if not service.is_installed(language):
        raise AlignmentModelMissingError(language)


def require_job_models(service: ModelService, whisper_model: str | None, language: str | None = None,
                       diarize: bool = True) -> None:
    """Raise LanguageNotSupportedError / WhisperModelUnknownError /
    ModelNotInstalledError / AlignmentModelMissingError unless a job can run with installed models.
    Runs before the pipeline, so a job never starts with (or downloads) a
    missing model, nor transcribes only to fail at alignment. The language
    comes first: no download makes a job in it possible. The alignment model
    is known only for an explicit language. whisper_model None: a job that
    runs no Whisper (identifying the speakers of a finished recording)."""
    require_language(language)
    if whisper_model is not None:
        require_whisper_model(whisper_model)
        if not service.is_installed(whisper_model):
            raise ModelNotInstalledError("whisper_model_missing", whisper_model)
    if diarize and not service.is_installed("diarize"):
        raise ModelNotInstalledError("diarization_model_missing", "diarize")
    if language is not None:
        require_alignment(service, language)
