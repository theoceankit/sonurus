"""Runs the app's pipeline on the AMI set and scores it (tests/quality/).

One variant = one way the audio reaches the models (a source file of the set,
optionally levelled or with another VAD threshold). Its clips are run in order
on one fresh speaker memory, as a user would: the speakers of the named clips
(by default the first one) are named after the reference (the editor's
"assign to a new speaker by name", or to the speaker of that name once it
exists), the other clips show whether they are recognised.
"""
import json
import os
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from tests.quality import metrics

CLIPS = ("es2002b", "es2002c", "es2002d")  # the first one is named, the others recognised
LONG_UTTERANCE = 3  # words; shorter ones are counted apart (backchannels)
LONG_SEGMENT = 15.0  # seconds; longer pipeline segments are counted


def set_dir() -> Path:
    return Path(os.getenv("SONORUS_EVAL_CACHE", Path.home() / ".cache" / "sonorus-eval")) / "ami"


@dataclass(frozen=True)
class Variant:
    name: str
    source: str               # file in the clip folder
    level: bool = False       # the gain the app gives each track of a live recording
    vad_onset: float | None = None
    split_words: bool = True  # segments cut where the word speaker changes (the app's default)
    fill_gaps: bool = True    # a sentence between turns given to the nearest turn (the app's default)
    base: str | None = None   # variant it is compared with; None = informative only
    what: str = ""


VARIANTS = [
    Variant("clean", "clean.wav", what="sum of the headsets"),
    Variant("clean+level", "clean.wav", level=True, base="clean",
            what="levelling on audio that needs none (levelling every import)"),
    Variant("clean-nosplit", "clean.wav", split_words=False,
            what="clean, a sentence never cut at a word-speaker change (before that cut)"),
    Variant("call", "call.wav", what="call: a device per participant"),
    Variant("call-nosplit", "call.wav", split_words=False,
            what="call, a sentence never cut at a word-speaker change (before that cut)"),
    Variant("call-nogap", "call.wav", fill_gaps=False,
            what="call, a sentence between diarization turns left unassigned (before the nearest turn)"),
    Variant("call+level", "call.wav", level=True, base="call", what="levelling of the call as one track"),
    Variant("call+vad0.3", "call.wav", vad_onset=0.3, base="call", what="VAD onset 0.3 instead of 0.5"),
    Variant("chromium-raw", "chromium-raw.webm", base="call",
            what="call recorded by Chromium, processing off: MediaRecorder Opus only"),
    Variant("chromium-default", "chromium-default.webm", base="chromium-raw",
            what="call recorded by Chromium as the app does: echo cancellation, noise suppression, AGC"),
    Variant("chromium-default-nogap", "chromium-default.webm", fill_gaps=False,
            what="chromium-default, a sentence between diarization turns left unassigned"),
    Variant("uneven", "uneven.wav", what="clean with one participant 20 dB down"),
    Variant("uneven-nogap", "uneven.wav", fill_gaps=False,
            what="uneven, a sentence between diarization turns left unassigned"),
    Variant("uneven+level", "uneven.wav", level=True, base="uneven", what="levelling of uneven as one track"),
]
BY_NAME = {v.name: v for v in VARIANTS}


class Pipeline:
    """The app's services, loaded once: TranscriptionController as the queue's child runs it."""

    def __init__(self, models_dir: Path):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")  # as the pipeline child: local models only
        from app.config import DEVICE
        from app.services.embedding_service import EmbeddingService
        from app.services.transcription_service import TranscriptionService

        self.device = DEVICE
        self.transcription = TranscriptionService(DEVICE, models_dir)
        self.embedding = EmbeddingService(DEVICE, models_dir=models_dir)

    def run(self, audio: Path, memory):
        from app.controllers.transcription_controller import TranscriptionController
        controller = TranscriptionController(
            transcription_service=self.transcription,
            embedding_service=self.embedding,
            memory_service=memory,
        )
        return controller.run_pipeline(str(audio))

    @contextmanager
    def vad_onset(self, onset: float | None):
        """WhisperX binarises the VAD scores with these at every transcribe() call."""
        params = self.transcription.model._vad_params
        saved = dict(params)
        if onset is not None:
            params["vad_onset"] = onset
        try:
            yield
        finally:
            params.clear()
            params.update(saved)

    @contextmanager
    def split_words(self, on: bool):
        """TranscriptBuilder reads the switch at every build()."""
        from app.services import transcript_builder
        saved = transcript_builder.SPLIT_AT_WORD_SPEAKERS
        transcript_builder.SPLIT_AT_WORD_SPEAKERS = on
        try:
            yield
        finally:
            transcript_builder.SPLIT_AT_WORD_SPEAKERS = saved

    @contextmanager
    def fill_gaps(self, on: bool):
        """TranscriptionService reads the switch at every transcribe()."""
        from app.services import transcript_builder
        saved = transcript_builder.ASSIGN_GAPS_TO_NEAREST_TURN
        transcript_builder.ASSIGN_GAPS_TO_NEAREST_TURN = on
        try:
            yield
        finally:
            transcript_builder.ASSIGN_GAPS_TO_NEAREST_TURN = saved


def load_audio(path: Path) -> np.ndarray:
    import whisperx
    return whisperx.load_audio(str(path))


def prepare(variant: Variant, clip: str, work: Path) -> Path:
    src = set_dir() / clip / variant.source
    if not variant.level:
        return src
    import shutil
    from app.services.audio_capture_service import AudioCaptureService
    track = work / f"{clip}.{variant.name}.track{src.suffix}"
    out = work / f"{clip}.{variant.name}.wav"
    shutil.copyfile(src, track)   # the app's levelling consumes its input
    AudioCaptureService(recordings_dir=work)._level(str(track), str(out))
    return out


def effective_speaker(seg) -> str | None:
    if seg.unassigned:
        return None
    return seg.speaker_resolved or seg.speaker_raw


def _speaker_embeddings(transcript, hyp_to_ref) -> dict[str, np.ndarray]:
    """Mean segment embedding per reference speaker, from the hyp speaker mapped to them."""
    out = {}
    for hyp, ref in hyp_to_ref.items():
        embs = [s.embedding for s in transcript.segments
                if effective_speaker(s) == hyp and s.embedding is not None]
        if ref and embs:
            out[ref] = np.mean(np.stack(embs), axis=0)
    return out


class _Recorder:
    """Keeps what EmbeddingService.extract_all returned for the last run: the
    voices the memory was matched with, saved for recomputing thresholds."""

    def __init__(self, embedding):
        self.segments = []
        self._extract_all = embedding.extract_all
        embedding.extract_all = self

    def __call__(self, audio, diarization):
        aggregated, self.segments = self._extract_all(audio, diarization)
        return aggregated, self.segments


class _ResultRecorder:
    """Keeps what TranscriptionService.transcribe returned for the last run:
    the segments before the transcript is built, with their words."""

    def __init__(self, transcription):
        self.segments = []
        self._transcribe = transcription.transcribe
        transcription.transcribe = self

    def __call__(self, *args, **kwargs):
        result, audio, diarization = self._transcribe(*args, **kwargs)
        self.segments = result["segments"]
        return result, audio, diarization


def voices(diarization_segments, transcript, raw_to_ref) -> dict:
    """Arrays for the .npz next to the report: every diarization turn with an
    embedding (raw speaker, who it really is, times, vector) and, for every
    transcript segment, the turn whose embedding it carries (-1: none) — the
    memory's profiles are built from those."""
    index = {id(d["embedding"]): k for k, d in enumerate(diarization_segments)}
    embeddings = (np.array([d["embedding"] for d in diarization_segments], dtype=np.float32)
                  if diarization_segments else np.zeros((0, 0), dtype=np.float32))
    return {
        "turn_speaker": np.array([d["speaker"] for d in diarization_segments], dtype=str),
        "turn_ref": np.array([raw_to_ref.get(d["speaker"]) or "" for d in diarization_segments], dtype=str),
        "turn_start": np.array([d["start"] for d in diarization_segments], dtype=float),
        "turn_end": np.array([d["end"] for d in diarization_segments], dtype=float),
        "turn_embedding": embeddings,
        "segment_turn": np.array([index.get(id(s.embedding), -1) if s.embedding is not None else -1
                                  for s in transcript.segments], dtype=int),
    }


def evaluate(pipeline: Pipeline, variant: Variant, work: Path,
             clips: tuple[str, ...] = CLIPS, named: frozenset[str] | None = None) -> dict:
    """Run the variant's clips on a fresh memory; per-clip scores and totals.

    named: the clips whose speakers are named (default: the first one); the
    others are recognised. "wrong" counts false matches in every clip, also
    in a named one, where people of an earlier clip are already in memory.
    """
    from app.services.speaker_memory_service import SpeakerMemoryService
    from app.services.transcript_storage_service import TranscriptStorageService

    named_clips = frozenset(named if named is not None else clips[:1])
    work.mkdir(parents=True, exist_ok=True)
    db = str(work / f"{variant.name}.db")
    memory, storage = SpeakerMemoryService(db_path=db), TranscriptStorageService(db_path=db)
    named: dict[str, str] = {}  # reference speaker → speaker id created by naming
    recorder = _Recorder(pipeline.embedding)
    result = _ResultRecorder(pipeline.transcription)
    rows = []
    try:
        for clip in clips:
            rows.append(_run_clip(pipeline, variant, work, clip, clip in named_clips,
                                  memory, storage, named, recorder, result))
    finally:
        del pipeline.embedding.extract_all  # back to the class's methods
        del pipeline.transcription.transcribe
    return _totals(variant, rows)


def _run_clip(pipeline, variant, work, clip, naming, memory, storage, named, recorder, result) -> dict:
    from app.api.routers.transcripts import assign_speaker
    from app.api.schemas import SpeakerAssignmentRequest
    from app.services.commit_service import CommitService

    ref_json = json.loads((set_dir() / clip / "ref.json").read_text())
    audio_path = prepare(variant, clip, work)
    audio = load_audio(audio_path)
    lag = 0.0
    if audio_path.suffix == ".webm":
        lag = metrics.estimate_lag(load_audio(set_dir() / clip / "call.wav"), audio, 16000)

    started = time.monotonic()
    with pipeline.vad_onset(variant.vad_onset), pipeline.split_words(variant.split_words), \
            pipeline.fill_gaps(variant.fill_gaps):
        transcript = pipeline.run(audio_path, memory)
    seconds = time.monotonic() - started

    ref = metrics.ref_words(ref_json["words"])
    segments = [(effective_speaker(s), s.start, s.end, s.text) for s in transcript.segments]
    hyp = metrics.shift_words(metrics.segment_words(segments), -lag)
    w = metrics.wer([x.text for x in ref], [x.text for x in hyp])
    hyp_to_ref = metrics.map_speakers(metrics.turns(ref), metrics.turns(hyp))
    # Utterances of 1–2 words are mostly backchannels ("yeah", "okay") over
    # someone else's speech, which Whisper tends to leave out; they are
    # counted apart so that lost sentences stand out.
    utts = metrics.utterances(ref)
    missed_all = metrics.missed_utterances(ref, hyp, utts)
    long_utts = [u for u in utts if len(u.words) >= LONG_UTTERANCE]
    missed = [u for u in missed_all if len(u.words) >= LONG_UTTERANCE]

    def level(u):
        a, b = int((u.start + lag) * 16000), int((u.end + lag) * 16000)
        return metrics.rms_dbfs(audio[max(0, a):max(0, b)])

    row = {
        "variant": variant.name, "clip": clip, "language": transcript.language,
        "wer": w.wer, "errors": w.errors, "ref_words": w.ref_words,
        "sub": w.substitutions, "del": w.deletions, "ins": w.insertions,
        "ref_speakers": len(ref_json["speakers"]),
        "hyp_speakers": len({s for s in hyp_to_ref}),
        "speaker_acc": metrics.speaker_accuracy(ref, hyp, hyp_to_ref),
        "recall_by_speaker": metrics.speaker_recall(ref, hyp),
        "utterances": len(long_utts), "missed": len(missed),
        "short": len(utts) - len(long_utts), "missed_short": len(missed_all) - len(missed),
        "missed_level": [round(level(u), 1) for u in missed],
        "found_level_median": float(np.median([level(u) for u in long_utts if u not in missed] or [np.nan])),
        "missed_text": [" ".join(x.text for x in u.words) for u in missed],
        "lag": lag, "seconds": seconds,
    }
    row.update(segment_scores(ref, segments, hyp, hyp_to_ref, utts, result.segments))
    # Chunks the no-speech check dropped, and whether any held real speech.
    row.update(metrics.no_speech_scores(pipeline.transcription.no_speech.last, ref, lag))

    storage.save(transcript)
    raw_to_ref = metrics.map_speakers(metrics.turns(ref), metrics.turns(metrics.segment_words(
        [(s.speaker_raw, s.start, s.end, s.text) for s in transcript.segments])))
    row["_voices"] = voices(recorder.segments, transcript, raw_to_ref)
    row["named_here"] = naming
    if named:
        hyp_to_known = {h: memory.get_name(h) for h in hyp_to_ref}
        rec = metrics.recognition(hyp_to_ref, hyp_to_known)
        # Similarity of each person's voice here to their own profile and,
        # for comparison, the highest one to someone else's profile.
        profiles = {n: memory.known_speakers[i] for n, i in named.items() if i in memory.known_speakers}
        own, other, scores = [], [], {}
        for ref_name, emb in _speaker_embeddings(transcript, hyp_to_ref).items():
            if ref_name in profiles:
                own.append(metrics.cosine(emb, profiles[ref_name]))
                other.append(max((metrics.cosine(emb, p) for n, p in profiles.items() if n != ref_name),
                                 default=float("nan")))
                scores[ref_name] = {"own": own[-1], "other": other[-1]}
        # scores: per person, for choosing thresholds from the JSON later.
        row.update(recognised=rec.correct, wrong=rec.wrong, new=rec.new,
                   similarity=float(np.mean(own)) if own else float("nan"),
                   other_similarity=float(np.nanmean(other)) if other else float("nan"),
                   scores=scores)
        # as the queue does after every job
        CommitService(memory, storage).commit_recognized_speakers(transcript)
    if naming:
        # The editor's "assign to a new speaker by name" for every diarised
        # speaker, or to the speaker of that name once one exists.
        for hyp_id, ref_name in hyp_to_ref.items():
            if ref_name:
                starts = [s.start for s in transcript.segments if effective_speaker(s) == hyp_id]
                request = (SpeakerAssignmentRequest(segment_starts=starts, speaker_id=named[ref_name])
                           if ref_name in named else
                           SpeakerAssignmentRequest(segment_starts=starts, speaker_name=ref_name))
                named[ref_name] = assign_speaker(transcript.db_id, request, storage, memory).speaker_id
    return row


def segment_scores(ref, segments, hyp, hyp_to_ref, utts, raw_segments) -> dict:
    """Unassigned, mixed, short-utterance and segment-shape counts of one clip.

    segments: the transcript's (effective speaker, start, end, text);
    raw_segments: what the pipeline returned before the transcript was built.
    """
    unassigned, unassigned_s = metrics.unassigned_segments(segments)
    mixed = metrics.mixed_segments(ref, segments)
    short_right, short_found = metrics.short_utterance_speakers(ref, hyp, hyp_to_ref, utts,
                                                                max_words=LONG_UTTERANCE - 1)
    # The ones over someone else's speech: the diarization gives that time
    # to whoever talks longer there.
    over_right, over_found = metrics.short_utterance_speakers(ref, hyp, hyp_to_ref, utts,
                                                              max_words=LONG_UTTERANCE - 1, over_others=True)
    shape = metrics.segment_shape(raw_segments, LONG_SEGMENT)
    return {
        "segments": mixed.segments, "unassigned": unassigned, "unassigned_s": unassigned_s,
        "mixed": mixed.mixed, "mixed_minority_words": mixed.minority_words,
        "short_right": short_right, "short_found": short_found,
        "short_over_right": over_right, "short_over_found": over_found,
        "raw_segments": shape.segments, "no_words": shape.no_words,
        "empty_text": shape.empty_text, "long_segments": shape.long,
    }


SEGMENT_COUNTS = ("segments", "unassigned", "unassigned_s", "mixed", "mixed_minority_words",
                  "short_right", "short_found", "short_over_right", "short_over_found", "raw_segments", "no_words", "empty_text", "long_segments")


NO_SPEECH_COUNTS = ("no_speech_chunks", "no_speech_dropped", "no_speech_dropped_speech", "no_speech_dropped_words")


def _totals(variant: Variant, clips: list[dict]) -> dict:
    total_ref = sum(c["ref_words"] for c in clips)
    later = [c for c in clips if not c["named_here"]]
    return {
        "variant": variant.name,
        "clips": clips,
        "wer": sum(c["errors"] for c in clips) / total_ref,
        "speaker_acc": float(np.mean([c["speaker_acc"] for c in clips])),
        "missed": sum(c["missed"] for c in clips),
        "utterances": sum(c["utterances"] for c in clips),
        "missed_short": sum(c["missed_short"] for c in clips),
        "short": sum(c["short"] for c in clips),
        "recognised": sum(c["recognised"] for c in later),
        "named_total": sum(c["recognised"] + c["wrong"] + c["new"] for c in later),
        "wrong": sum(c.get("wrong", 0) for c in clips),
        "similarity": float(np.nanmean([c["similarity"] for c in later])),
        "other_similarity": float(np.nanmean([c["other_similarity"] for c in later])),
        "own_min": float(np.nanmin([s["own"] for c in later for s in c["scores"].values()] or [np.nan])),
        "other_max": float(np.nanmax([s["other"] for c in later for s in c["scores"].values()] or [np.nan])),
        **{k: sum(c[k] for c in clips) for k in SEGMENT_COUNTS},
        **{k: sum(c[k] for c in clips) for k in NO_SPEECH_COUNTS},
        "no_speech_max_speech": float(np.nanmax([c["no_speech_max_speech"] for c in clips] + [np.nan])),
        "no_speech_min_other": float(np.nanmin([c["no_speech_min_other"] for c in clips] + [np.nan])),
        "recall_by_speaker": {
            spk: float(np.mean([c["recall_by_speaker"][spk] for c in clips if spk in c["recall_by_speaker"]]))
            for spk in sorted({s for c in clips for s in c["recall_by_speaker"]})
        },
    }


# ── language detection on the padded set (test_language.py) ─────────────────

def padded_dir() -> Path:
    return set_dir().parent / "padded"


def load_wav(path: Path) -> np.ndarray:
    import wave
    with wave.open(str(path)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768


def detect_language(pipeline: "Pipeline", audio: np.ndarray) -> dict:
    """The language of a recording the old way (WhisperX: the first 30 s of the
    file, top language) and the app's way (from the speech of the VAD pass), as
    the first steps of FasterWhisperPipeline.transcribe() run them: VAD, merge
    the chunks, detect. No decoding."""
    from app.services import language_detection as ld

    model, hook = pipeline.transcription.model, pipeline.transcription.language
    probs = ld.whisper_probs(model)
    first = probs(audio, [(0.0, min(30.0, len(audio) / ld.SAMPLE_RATE))])
    old = max(first, key=first.get)

    started = time.monotonic()
    scores = model.vad_model({"waveform": model.vad_model.preprocess_audio(audio), "sample_rate": ld.SAMPLE_RATE})
    model.vad_model.merge_chunks(scores, 30, onset=model._vad_params["vad_onset"],
                                 offset=model._vad_params["vad_offset"])
    new = model.detect_language(audio)
    det = hook.last
    return {
        "old": old, "old_p": first[old],
        "new": new, "new_p": det.probability if det else None,
        "speech_s": det.speech_s if det else 0.0, "windows": det.windows if det else 0,
        "speech_start": det.start if det else None,
        "seconds": time.monotonic() - started,
    }


# ── hallucinations on the padded set (test_hallucinations.py) ───────────────

HALLUCINATION_MARGIN_S = 0.5  # a word this close to an insert's edge is not counted


def _align_model(pipeline: "Pipeline", language: str):
    """The app's alignment model of a language (the catalog's repo, from disk),
    loaded once; None when it is not installed in the models folder."""
    cache = pipeline.__dict__.setdefault("_align_models", {})
    if language not in cache:
        import whisperx
        from app.services.model_service import ALIGNMENT_CATALOG, ModelService
        svc = pipeline.transcription
        models = ModelService(svc.models_dir / "whisper", alignment_models_dir=svc.models_dir / "alignment")
        if language in ALIGNMENT_CATALOG and not models.is_installed(language):
            cache[language] = None
        else:
            cache[language] = whisperx.load_align_model(
                language_code=language, device=pipeline.device,
                model_name=ALIGNMENT_CATALOG.get(language, {}).get("hf_repo"),
                model_dir=str(svc.models_dir / "alignment"), model_cache_only=True)
    return cache[language]


def _aligned_words(pipeline, segments, language, audio) -> list[metrics.Word]:
    import whisperx
    if not segments:
        return []
    model, meta = _align_model(pipeline, language)
    out = []
    for seg in whisperx.align([dict(s) for s in segments], model, meta, audio, pipeline.device)["segments"]:
        for w in seg.get("words", []):
            start, end = w.get("start", seg["start"]), w.get("end", seg["end"])
            out += [metrics.Word(t, start, end, None) for t in metrics.normalize(w["word"], language)]
    return out


def _reference(ref: dict, language: str) -> list[metrics.Word]:
    """AMI words or FLEURS sentences as normalised words with their times."""
    if "words" in ref:
        return [metrics.Word(t, w["start"], w["end"], None)
                for w in ref["words"] for t in metrics.normalize(w["word"], language)]
    return [metrics.Word(t, s["start"], s["end"], None)
            for s in ref["sentences"] for t in metrics.normalize(s["text"], language)]


def hallucinations(pipeline: "Pipeline", audio: np.ndarray, ref: dict) -> dict | None:
    """Words in the inserts of one padded recording, without the no-speech
    check (old) and with it (new), from one decoding: transcribe() as the app
    calls it with the check off, the chunks it would drop taken out after, then
    alignment of each list as the app aligns. No diarization. None when the
    alignment model of the detected language is not installed."""
    from app.config import NO_SPEECH_THRESHOLD, WHISPER_BATCH_SIZE
    from app.services import no_speech

    svc = pipeline.transcription
    saved = no_speech.THRESHOLD
    no_speech.THRESHOLD = None
    started = time.monotonic()
    try:
        svc.no_speech.reset()
        result = svc.model.transcribe(audio, batch_size=WHISPER_BATCH_SIZE)
        segments = svc.no_speech.filter(result["segments"])
    finally:
        no_speech.THRESHOLD = saved
    chunks = svc.no_speech.last
    assert len(chunks) == len(segments), (
        f"{len(chunks)} no-speech probabilities for {len(segments)} chunks: WhisperX no longer decodes "
        "through the model the hook wraps")
    language = result["language"]
    if _align_model(pipeline, language) is None:
        return None
    kept, _dropped = no_speech.drop(segments, [c["no_speech_prob"] for c in chunks], NO_SPEECH_THRESHOLD)
    chunks = [{**c, "dropped": c["no_speech_prob"] >= NO_SPEECH_THRESHOLD} for c in chunks]

    spans = [(i["start"], i["end"]) for i in ref["inserts"]]
    reference = _reference(ref, ref["language"])
    out = {"language": language, "inserts_s": sum(b - a for a, b in spans)}
    for way, segs in (("old", segments), ("new", kept)):
        words = _aligned_words(pipeline, segs, language, audio)
        inserted = metrics.words_in_spans(words, spans, HALLUCINATION_MARGIN_S)
        invented = metrics.invented_in_spans([x.text for x in reference], words, spans, HALLUCINATION_MARGIN_S)
        w = metrics.wer([x.text for x in reference], [x.text for x in words])
        out[way] = {"inserted": len(inserted), "inserted_text": " ".join(x.text for x in inserted),
                    "invented": len(invented), "invented_text": " ".join(x.text for x in invented),
                    "wer": w.wer, "errors": w.errors, "ref_words": w.ref_words}
    out.update(metrics.no_speech_scores(chunks, reference))
    out["seconds"] = time.monotonic() - started
    return out
