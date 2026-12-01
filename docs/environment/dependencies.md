---
sidebar_position: 4
---

# Dependencies

Complete list of project dependencies — ML models, Python packages, and system requirements. Maintained to track distribution concerns (licensing, gated models, model weights size).

---

## ML Models

Models are downloaded from HuggingFace Hub only when the user starts a download (Settings → Models, or the alignment model dialog), never by a job, and kept in the data directory: `$SONORUS_DATA_DIR/.models/` (`config.MODELS_DIR`), with `whisper/`, `hf/` (diarization and speaker embedding) and `alignment/`. Jobs read them from there only ([Transcription Queue](../services/TranscriptionQueue.md)).

| Model | HuggingFace ID | Size | License | Access |
|---|---|---|---|---|
| Whisper (CTranslate2): tiny, base, small, medium, large-v3 | `Systran/faster-whisper-{tiny,base,small,medium,large-v3}` | 39 MB – 1.55 GB; large-v3, the default, 1.55 GB | MIT | Public |
| Speaker Diarization | `pyannote/speaker-diarization-community-1` | ~34 MB | CC-BY-4.0 | **Gated** — requires a HuggingFace token |
| Speaker Embedding (speaker memory) | `embedding` subfolder of `pyannote/speaker-diarization-community-1` — WeSpeaker ResNet34-LM | (included above) | CC-BY-4.0 | Comes with diarization |
| Voice Activity Detection | PyAnnote segmentation weights bundled with the `whisperx` package (`whisperx/assets/`) | (in the package) | BSD-2-Clause (WhisperX) | Installed with the package, nothing to download |
| Alignment EN | `facebook/wav2vec2-base-960h` | ~378 MB | Apache 2.0 | Public |
| Alignment FR, DE, ES, IT | `facebook/wav2vec2-base-10k-voxpopuli-ft-{fr,de,es,it}` | ~378 MB each | CC-BY-NC-4.0 | Public |
| Alignment RU | `jonatasgrosman/wav2vec2-large-xlsr-53-russian` | ~1.2 GB | Apache 2.0 | Public |
| Alignment, other languages | one wav2vec2 checkpoint per language, see `ALIGNMENT_CATALOG` | ~1.2 GB each | per repo | Public |

> The speaker embedding model is WeSpeaker ResNet34-LM trained on VoxCeleb: H. Wang, C. Liang, S. Wang, Z. Chen, B. Zhang, X. Xiang, Y. Deng, Y. Qian, "Wespeaker: A research and production oriented speaker embedding learning toolkit", ICASSP 2023. Its weights follow the VoxCeleb licence, CC-BY-4.0. The app does not ship any model weights: they are downloaded from HuggingFace, the gated diarization model with the user's token.

> Alignment models come from the app's own catalog, `ALIGNMENT_CATALOG` in `app/services/model_service.py` (40 languages, one model each), never from WhisperX's defaults. The model of a recording's language is loaded once the language is known (named by the job, or detected).

### Gated PyAnnote Models

The gated PyAnnote models require:
1. A registered account at [huggingface.co](https://huggingface.co)
2. Accepting the terms of use on each model's page
3. The token of that account in **Settings → API Keys**

Without a token, the download fails with `no_token`.

---

## Python Packages

### Pipeline Core

| Package | Version | Role |
|---|---|---|
| `whisperx` | 3.8.6 | ASR pipeline — wrapper around faster-whisper + PyAnnote |
| `faster-whisper` | 1.2.1 | Fast Whisper inference via CTranslate2 |
| `ctranslate2` | 4.8.5 | Quantized inference engine |
| `pyannote-audio` | 4.0.7 | Speaker diarization and embedding extraction |
| `torch` | 2.8.0 | Model inference — CPU and CUDA |
| `torchaudio` | 2.8.0 | Audio loading and resampling for WhisperX and pyannote |
| `transformers` | 4.57.6 | HuggingFace alignment model loading |

### Data and Math

| Package | Version | Role |
|---|---|---|
| `numpy` | 2.4.4 | Embedding operations, audio arrays |
| `scipy` | 1.17.1 | Supporting computations |
| `scikit-learn` | 1.8.0 | Cosine similarity for speaker matching |

### PyAnnote Ecosystem

| Package | Version |
|---|---|
| `pyannote-core` | 6.0.1 |
| `pyannote-database` | 6.1.1 |
| `pyannote-metrics` | 4.0.0 |
| `pyannote-pipeline` | 4.0.0 |
| `pytorch-lightning` | 2.6.1 |
| `pytorch-metric-learning` | 2.9.0 |

---

## System Requirements

| Requirement | Minimum | Recommended |
|---|---|---|
| Python | 3.11 | 3.11 |
| RAM | 8 GB | 16 GB |
| VRAM (GPU) | — | 8 GB (CUDA) |
| Disk (models) | 5 GB | 10 GB (all alignment models cached) |
| CUDA | — | 12.x |

On CPU, Whisper runs with `int8` quantization. On CUDA — `int8_float16`.

---

## Licenses and Distribution

| Component | License | Notes |
|---|---|---|
| OpenAI Whisper (weights) | MIT | No restrictions |
| Systran/faster-whisper-* (weights) | MIT | No restrictions |
| PyAnnote (code) | MIT | No restrictions |
| PyAnnote (weights) | [pyannote/licensing](https://github.com/pyannote/pyannote-audio/blob/develop/LICENSE.txt) | HuggingFace registration required |
| PyTorch | BSD-style | No restrictions |

> **Distribution note:** PyAnnote weights cannot be redistributed directly — they must be downloaded per-user through HuggingFace Hub with an individual token. This is the key constraint for any offline distribution scenario.
