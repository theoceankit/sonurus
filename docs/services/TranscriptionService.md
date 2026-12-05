---
sidebar_position: 5
---

# Transcription Service

`TranscriptionService` is the first step of the pipeline. It performs the full audio processing cycle: transcription, word-level alignment, and speaker diarization.

Produces three objects that flow into different parts of the system.

---

## Position in the pipeline

```
audio_path
    ↓
TranscriptionService.transcribe()
    → result       → TranscriptBuilder.build()
    → audio        → EmbeddingService.extract_all()
    → diarization  → EmbeddingService.extract_all()   (exclusive diarization)
```

---

## Methods

### `__init__(device, models_dir=MODELS_DIR, model_name=WHISPER_MODEL)`

Loads the job's Whisper model at initialisation time, from `models_dir/whisper` (`whisperx.load_model(..., download_root=...)`). A model that cannot be loaded raises `RuntimeError`.

**Parameters:**
- `device` — `"cuda"` or `"cpu"`
- `models_dir` — the models folder, `$SONORUS_DATA_DIR/.models` (`config.MODELS_DIR`); alignment and diarization models are read from it too
- `model_name` — the job's Whisper model, one of `WHISPER_CATALOG` (`tiny`, `base`, `small`, `medium`, `large-v3`); `create_controller()` passes the job's, the default is `large-v3` (`config.WHISPER_MODEL`)

**Compute type** is selected automatically (`config.WHISPER_COMPUTE_TYPE_CUDA`, `WHISPER_COMPUTE_TYPE_CPU`):
- CUDA → `int8_float16` (faster, less VRAM); `float16` on GPUs older than Turing (compute capability below 7.5), which have no `int8_float16`
- CPU → `int8`

The model is loaded once at object construction — not on every `transcribe()` call. With `model_name=None` no Whisper is loaded: such a service only runs `realign()`.

---

### `transcribe(audio_path, language=None, diarize_speakers=True, on_step=None, on_share=None, on_text=None) → (result, audio, diarization)`

`language` is the job's language, or `None` to detect it; with `diarize_speakers=False` (a job without diarization) steps 4 and 5 are skipped. Runs five sequential steps:

**1. Audio loading**
```python
audio = whisperx.load_audio(audio_path)
```
Returns `np.array` (mono, 16 kHz). WhisperX decodes the file with ffmpeg; if ffmpeg fails (the file is damaged past the first second the job read before loading the models), `AudioUnreadableError` is raised (`app/services/audio_probe.py`, job error code `audio_unreadable`).

**2. Transcription (ASR)**
```python
result = self.model.transcribe(audio, batch_size=WHISPER_BATCH_SIZE, language=language)   # WHISPER_BATCH_SIZE = 2
```
Whisper detects the language (unless the job names one) and splits speech into segments with text. The batch size is kept at 2 for less activation memory while decoding.

**Language detection.** WhisperX on its own detects the language from the first 30 s of the file, silence, ring tones and music included, and takes the most likely language however unsure. A live recording usually starts with silence, and a wrong language puts the whole transcript into another language or fails the job on an alignment model it does not need. So `__init__` hooks `app/services/language_detection.py` into the pipeline (`install()`): the VAD model's `merge_chunks()` is wrapped to keep what it returns, and the pipeline's `detect_language()`, which `transcribe()` calls right after it when no language was given, is replaced. The language then comes from the speech of the same VAD pass, with no second VAD run:

- the first 30 s of speech (`LANGUAGE_WINDOW_S`), the intervals glued together and padded to Whisper's 30 s window; Whisper's encoder gives the probability of every language;
- if the most likely language is below `LANGUAGE_CONFIDENT` (0.8), up to two more windows (`LANGUAGE_MAX_WINDOWS` = 3 in all): 30 s around the middle of the speech and 30 s at its end, never overlapping a window already taken; the probabilities are averaged over the windows, weighted by their seconds of speech, and the most likely language wins;
- if VAD found no speech, WhisperX's own detection runs as before.

**A language that cannot be aligned stops the job when it is detected.** `transcribe()` calls `detect_language()` after the VAD and before it decodes any chunk, so the language detected from speech is checked right there (`SpeechLanguage.on_detected` → `require_alignment()`): a language outside `ALIGNMENT_CATALOG` raises `LanguageNotSupportedError` (job error code `language_not_supported`; no model exists, nothing to download), and a catalog language whose model is not downloaded raises `AlignmentModelMissingError`. The job fails in seconds instead of after the whole recording was transcribed. Whisper knows about 100 languages, the catalog 40; a language outside it is most often a wrong detection (Bulgarian, Belarusian, Macedonian or Serbian for Russian speech), and the way out is to choose the language in the job's Transcription settings and retry. A guess WhisperX made without speech is not checked: nothing will be aligned.

The log names the language, its probability, how much speech in how many windows and where in the recording it was, e.g. `Language: ru (0.97) from 30 s of speech in 1 window, speech 0:42–3:10`. How the old and the new way compare on recordings with silence, noise, a ring tone or music before the speech: [Quality tests → Language detection](../testing/quality.md#language-detection).

**Chunks without speech.** WhisperX decodes each chunk the VAD passes (up to 30 s) in one `generate()` call, without Whisper's own safeguards: no temperature fallback and no compression-ratio, log-probability or no-speech check. Digital silence and room noise never reach the decoder, the VAD drops them; ring tones and music do, and Whisper writes a stock phrase there ("Thank you.", "Продолжение следует...", "Дякую за перегляд!"). On such a chunk Whisper's own no-speech probability is high while its log probability is not low, so `app/services/no_speech.py` checks the no-speech probability alone. `__init__` wraps the pipeline's CTranslate2 model (`install()`): `generate()` is called as WhisperX calls it, plus `return_no_speech_prob=True`, and the probability of every chunk is kept in order. Right after `transcribe()`, before alignment, a segment (one per chunk) whose probability is at or above `NO_SPEECH_THRESHOLD` (0.8) is dropped with its text; nothing is decoded again. If the probabilities do not match the segments one to one (a WhisperX change), every segment is kept and a warning is logged. A segment whose text is empty or only whitespace (a chunk Whisper heard no words in) is dropped too: aligned, it became an empty segment of up to 30 s with a speaker. A recording with no segments left goes on as one where the VAD found no speech (below). The log names what was dropped, e.g. `Dropped 1 of 8 chunks as no speech: 0:15–0:16 (0.89) "Thank you."`.

The threshold was chosen on Whisper large-v3, the default model; for small and medium it is not checked. How it does on recordings with silence, noise, a ring tone or music before and between the speech: [Quality tests → Hallucinations](../testing/quality.md#hallucinations).

**Progress.** All optional, for the progress of the job ([Transcription Queue](TranscriptionQueue.md)). `on_step(text)` is called as alignment (`Aligning words…`) and diarization (`Identifying speakers…`) start. `on_share(value)` follows the share done of each of Whisper (chunks decoded), alignment (WhisperX's `progress_callback`) and diarization (a pyannote hook, `diarization.progress_hook()`: segmentation 0–0.1 and the speakers' embeddings 0.1–0.99, by the time each takes, never back). `on_text(fragments)` gets Whisper's text chunk by chunk as it is decoded, `[{start, end, text}]` with the chunk's times: `app/services/whisper_progress.py` records the VAD's chunks from `merge_chunks` (as language detection does) and gives the pipeline a subclass whose `__call__` passes WhisperX's per-chunk outputs through it. A chunk the no-speech check will drop, or one with no words, is not sent, so what is shown is what the transcript keeps before alignment. A pipeline whose class cannot be swapped sends no text and logs a warning. `realign()` reports the same, without Whisper.

**No speech.** With no segments after step 2, alignment and diarization are skipped and neither model is loaded: `transcribe()` returns `{"segments": [], "word_segments": [], "language": ...}` and `diarization` is `None`, and the job saves an empty transcript. The language is whatever Whisper guessed and is not checked.

**3. Alignment**
```python
align_model, metadata = whisperx.load_align_model(
    language_code=..., device=..., model_name=ALIGNMENT_CATALOG[language]["hf_repo"],
    model_dir=..., model_cache_only=True)
result = whisperx.align(result["segments"], align_model, metadata, audio, device)
```
Refines timestamps to word level. The alignment model depends on the language detected in step 2: the catalog's repo for it, read from `.models/alignment` only. Before anything loads, `require_alignment()` checks the language once more — an explicit one is not detected, and the queue's pre-flight refuses it anyway: outside the catalog `LanguageNotSupportedError`, a catalog language whose model is not installed `AlignmentModelMissingError`. WhisperX's `No default align-model` error is never reached. WhisperX's own default is never used for a catalog language: for English, French, German, Spanish and Italian it is a torchaudio bundle that `torch.hub` would download from `download.pytorch.org` in the middle of the job (the pipeline child refuses those downloads). The catalog's repos for these five are the same checkpoints: the same emissions on the same audio, except Spanish, where the torchaudio bundle's labels for `k`, `w` and `ü` are one row off its weights and the Hub repo's are not.

After loading the align model, `torch.cuda.empty_cache()` is called to free VRAM before the next inference step.

**4. Diarization**

Skipped with `diarize_speakers=False`: nothing of the diarization model is loaded, the result has no speakers and `diarization` is `None`.
```python
diarize_model = whisperx.diarize.DiarizationPipeline(model_name=str(diarization_model_dir()), device=device)
regular, exclusive = diarize(diarize_model, audio)   # app/services/diarization.py
```
The pipeline loads from the folder the app ships (`models/speaker-diarization-community-1`, `app/diarization_model.py`), offline; a folder without its files raises `DiarizationModelMissingError` (`error_code` `diarization_model_missing`). PyAnnote splits the audio into spans and assigns each to a speaker (`SPEAKER_00`, `SPEAKER_01`, …). Its pipeline returns two diarizations with the same labels, and `diarize()` keeps both (whisperx's own call returns only the first):

- **regular** — speakers may overlap: when two people talk at once, both have a span there;
- **exclusive** — one speaker at a time: overlapped speech goes to one of them.

**5. Speaker assignment**
```python
result = whisperx.assign_word_speakers(regular, result)
assign_gap_sentences(result, regular[["start", "end", "speaker"]].itertuples(index=False))
```
Each segment and each word with a time in `result` receives a `speaker` label from the regular diarization: the speaker with the most time inside it. A word without a time, or one in a gap between diarization spans, gets none. Words keep the regular diarization even where it overlaps: a short reply over someone else's speech ("yeah") usually has a span of its own speaker there, which the exclusive diarization gives to whoever talks longer. On the AMI quality set the exclusive one, with and without cutting at word speakers and with any minimum piece, put no more 1–2-word utterances under the right person and fewer words in the call variants.

A segment that overlaps no span at all — a short or quiet sentence the diarization did not mark, or one of zero length — then gets the speaker of the nearest span within 1 s ([Sentences between turns](TranscriptBuilder.md#sentences-between-turns)); further away it keeps none and becomes Unassigned.

The segment's label is only used when its words have a single speaker: `TranscriptBuilder` cuts a segment whose words belong to different speakers (see [TranscriptBuilder](TranscriptBuilder.md#splitting-at-a-speaker-change)).

The exclusive diarization is returned for the voice embeddings: its spans hold one voice each, so another person's overlapped speech stays out of a speaker's embedding. On the AMI quality set it lowered the similarity to other people's profiles without changing the similarity to one's own.

---

### `realign(audio_path, segments, language, on_step=None, on_share=None) → (result, audio, diarization)`

For a finished recording transcribed without speakers ([Identify speakers](../api/endpoints.md#post-transcriptsididentify-speakers)). Its stored segments (`{start, end, text}`, the user's edits included) are aligned in its language as in step 3, without Whisper, then diarized and assigned speakers as in steps 4 and 5. The text stays as it is: `TranscriptBuilder` cuts a sentence where its speaker changes, word for word. Text that was never said, or a sentence rewritten whole, does not align; WhisperX keeps it at the segment's own time and the segment takes the speaker it overlaps most. On three 3-minute AMI clips the speakers matched those of the regular pipeline in 98–100% of the time, with digits, letters outside the model's alphabet and corrected or deleted words.

---

## Output

| Variable | Type | Used by |
|---|---|---|
| `result` | `dict` with `result["segments"]`, `result["language"]` (the language Whisper detected or was given; set again after alignment and speaker assignment, which drop it) | `TranscriptBuilder.build()` |
| `audio` | `np.array` (mono, 16 kHz) | `EmbeddingService.extract_all()` |
| `diarization` | `DataFrame`: `start`, `end`, `speaker` — the exclusive diarization; `None` without diarization or without speech | `EmbeddingService.extract_all()`, then `TranscriptBuilder.attach_embeddings()` |

---

## Requirements

- The PyAnnote diarization model, which ships with the app (`models/speaker-diarization-community-1`), for a job with diarization; no HuggingFace token is needed, and transcription runs offline
- Any audio/video file `ffmpeg` can decode — `whisperx.load_audio()` resamples it to 16 kHz mono
