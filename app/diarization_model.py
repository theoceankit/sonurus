"""The speaker diarization model, shipped with the app.

pyannote speaker-diarization-community-1 (CC BY 4.0) is committed to the
repository in models/speaker-diarization-community-1, with its LICENSE and
NOTICE; the installer build copies the folder next to app/ (scripts/bundle-backend.js).
So the folder lies next to app/ both in a source checkout and in an installed
app, and nothing is downloaded: no Hugging Face account or token is needed.

Diarization (whisperx DiarizationPipeline) and the voice embeddings of speaker
memory (EmbeddingService, its embedding/ subfolder) both load from here. The
files are the ones the app used to download from the Hub at the same revision,
so voices stored before stay comparable (EMBEDDING_MODEL_ID is unchanged).
"""
from pathlib import Path

DIARIZATION_MODEL_DIR = Path(__file__).resolve().parent.parent / "models" / "speaker-diarization-community-1"

# What the pipeline loads: its config, and the models config.yaml names.
PIPELINE_FILES = (
    "config.yaml",
    "segmentation/pytorch_model.bin",
    "embedding/pytorch_model.bin",
    "plda/plda.npz",
    "plda/xvec_transform.npz",
)


class DiarizationModelMissingError(RuntimeError):
    """The model's files are not where the app put them: a broken installation.
    A job that meets it fails with error_code diarization_model_missing."""

    job_error_code = "diarization_model_missing"

    def __init__(self, model_dir: Path, missing: list[str]):
        self.model_dir = model_dir
        self.missing = missing
        super().__init__(
            f"The speaker diarization model is missing from {model_dir} ({', '.join(missing)}). "
            "Reinstall Sonorus; when running from source, check out the repository again."
        )


def missing_files(model_dir: Path | None = None) -> list[str]:
    model_dir = model_dir or DIARIZATION_MODEL_DIR
    return [name for name in PIPELINE_FILES if not (model_dir / name).is_file()]


def is_present(model_dir: Path | None = None) -> bool:
    return not missing_files(model_dir)


def diarization_model_dir(model_dir: Path | None = None) -> Path:
    """The model's folder; DiarizationModelMissingError if any file is missing."""
    model_dir = model_dir or DIARIZATION_MODEL_DIR
    missing = missing_files(model_dir)
    if missing:
        raise DiarizationModelMissingError(model_dir, missing)
    return model_dir
