import os
import threading
from pathlib import Path

# Reduces CUDA memory fragmentation — must be set before any CUDA allocation.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

# Absolute: GET /health reports it, and Electron compares it with its own.
DATA_DIR = Path(os.getenv("SONORUS_DATA_DIR", ".")).resolve()
MODELS_DIR = DATA_DIR / ".models"
WHISPER_MODELS_DIR = MODELS_DIR / "whisper"
ALIGNMENT_MODELS_DIR = MODELS_DIR / "alignment"

# App-owned audio referenced by transcriptions.audio_file: live recordings
# (sonorus-rec-*) and copies of imported files (sonorus-import-*).
# Must not live in the OS temp dir — it is wiped on reboot on many systems.
RECORDINGS_DIR = DATA_DIR / "recordings"

# Speaker photos, one file per photo; speaker_meta.photo holds the file name.
SPEAKER_PHOTOS_DIR = DATA_DIR / "speaker_photos"

# Copies of the .ics files calendars were added from (app/services/calendar_service.py);
# a data reset keeps them, as it keeps the calendars.
CALENDARS_DIR = DATA_DIR / "calendars"

# Optional GPU download (packaged app on Linux / Windows, set by Electron):
# its folder in the app's data dir and the manifest shipped with the build.
# Unset (dev, macOS) → no download is offered.
GPU_DIR = Path(os.environ["SONORUS_GPU_DIR"]) if os.getenv("SONORUS_GPU_DIR") else None
GPU_MANIFEST = Path(os.environ["SONORUS_GPU_MANIFEST"]) if os.getenv("SONORUS_GPU_MANIFEST") else None
# Watching which other apps hold a microphone (MicActivityService); "0" turns it
# off, as the tests do.
MIC_WATCH = os.environ.get("SONORUS_MIC_WATCH", "1") != "0"
# "stdin": the backend was started by the app and ends when its stdin reaches
# EOF, i.e. when the app is gone (app/lifeline.py). Unset when started by hand.
LIFELINE = os.environ.get("SONORUS_LIFELINE")

# TranscriptionService
WHISPER_MODEL = "large-v3"
WHISPER_BATCH_SIZE = 2  # lower batch = less activation memory during transcription
WHISPER_COMPUTE_TYPE_CPU = "int8"

# Language auto-detection (app/services/language_detection.py): windows of
# speech found by VAD; more windows only when the first one is not confident.
LANGUAGE_WINDOW_S = 30.0
LANGUAGE_CONFIDENT = 0.8
LANGUAGE_MAX_WINDOWS = 3

# A chunk Whisper gives a no-speech probability at or above this is dropped
# before alignment: on ring tones and music it writes stock phrases ("Thank
# you.") with 0.85-0.99, on speech it stayed at 0.71 at most (large-v3,
# quality set, long recordings included); 0.6 would drop real speech.
NO_SPEECH_THRESHOLD = 0.8

# EmbeddingService: WeSpeaker ResNet34-LM (256 values), the embedding model of
# the diarization pipeline, read from its subfolder of the model the app ships
# (app/diarization_model.py).
EMBEDDING_SUBFOLDER = "embedding"
# Stored in the database next to the voices it computed: voices of another
# model cannot be compared with these (SpeakerMemoryService resets them).
EMBEDDING_MODEL_ID = "wespeaker-resnet34-lm"
# How a voice is averaged from embeddings (voice_vector) and from which
# recordings (possible matches only once confirmed; every other recording, however
# far from the stored profile), stored in the database next to the profiles:
# profiles averaged another way are recomputed from the database when the
# backend starts (CommitService.recompute_outdated_profiles).
VOICE_AVERAGING_ID = "unit-duration-weighted-confirmed-unguarded-turn-owner"
EMBEDDING_SAMPLE_RATE = 16000
EMBEDDING_MIN_DURATION = 1.0

# SpeakerMemoryService. Cosine similarity at which a voice is matched to a
# profile. Chosen on the quality tests (docs/testing/quality.md):
# the same person in another recording scores 0.56-0.95 (median 0.85), other
# people at most 0.49, also across three groups of four in one memory.
SPEAKER_SIMILARITY_THRESHOLD = 0.6
# Lower than the one above: voices that reach that one are recognized by
# themselves and come up for review only as a possible match.
SPEAKER_SUGGESTION_THRESHOLD = 0.5
# A speaker recognized below this similarity is a possible match: the Editor asks
# the user to confirm them. On the quality tests 5 % of the same person's scores
# are below 0.69, so about one recognition in fourteen comes up.
POSSIBLE_MATCH_CEILING = 0.7

# Database
DB_PATH = os.getenv("DB_PATH", str(DATA_DIR / "speaker_memory.db"))


# Device: "cuda" when PyTorch can use a GPU, else "cpu". DEVICE and
# WHISPER_COMPUTE_TYPE_CUDA are worked out on first read (module __getattr__),
# not at import: importing torch takes most of a second, and the API process
# would otherwise load it as it starts (docs/environment/configuration.md).
# The backend reads DEVICE in the background soon after it starts
# (app/api/main.py), so Settings → GPU does not wait for it.
def _device() -> str:
    import torch
    return "cuda" if torch.cuda.is_available() else "cpu"


def _whisper_compute_type_cuda() -> str:
    # int8_float16 requires Turing (CC >= 7.5); fall back to float16 on older GPUs
    if __getattr__("DEVICE") == "cuda":
        try:
            import torch
            if torch.cuda.get_device_capability() < (7, 5):
                return "float16"
        except Exception:
            pass
    return "int8_float16"


# Name → the function that works it out, looked up when read.
_LAZY = {"DEVICE": "_device", "WHISPER_COMPUTE_TYPE_CUDA": "_whisper_compute_type_cuda"}
# Reentrant: WHISPER_COMPUTE_TYPE_CUDA reads DEVICE.
_lazy_lock = threading.RLock()


def __getattr__(name: str):
    work_out = _LAZY.get(name)
    if work_out is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    # One thread works it out; another reading meanwhile waits for it. Once
    # set, the module attribute answers without coming here again (and a
    # test's monkeypatch.setattr replaces it as any other).
    with _lazy_lock:
        if name not in globals():
            globals()[name] = globals()[work_out]()
    return globals()[name]
