"""Text of Whisper's chunks as they are decoded, before transcribe() returns.

The fake pipeline does what WhisperX 3.8.6's FasterWhisperPipeline.transcribe
does: the VAD's chunks come from vad_model.merge_chunks, each chunk's text from
iterating self.__call__ over them, in order."""
import pytest

from app.services import no_speech, whisper_progress


class FakeVad:
    def __init__(self, chunks):
        self._chunks = chunks

    @staticmethod
    def merge_chunks(chunks, *args, **kwargs):
        return [dict(c) for c in chunks]


class FakePipeline:
    def __init__(self, chunks, texts, probs_hook=None):
        self.vad_model = FakeVad(chunks)
        self._texts = texts
        self.probs_hook = probs_hook
        self.called = 0

    def __call__(self, inputs, batch_size=None):
        if not hasattr(inputs, "__next__"):
            return {"plain": inputs}
        return self._run(inputs)

    def _run(self, inputs):
        for i, _ in enumerate(inputs):
            if self.probs_hook is not None:
                self.probs_hook(i)
            yield {"text": self._texts[i]}

    def transcribe(self, audio):
        vad_segments = self.vad_model.merge_chunks(self.vad_model._chunks, 30)
        segments = []
        for idx, out in enumerate(self.__call__(iter(vad_segments))):
            segments.append({"text": out["text"], "start": round(vad_segments[idx]["start"], 3),
                             "end": round(vad_segments[idx]["end"], 3)})
        return {"segments": segments}


class FakeNoSpeech:
    def __init__(self, probs):
        self.probs = []
        self._all = probs

    def decoded(self, i):
        self.probs.append(self._all[i])


CHUNKS = [{"start": 0.0312, "end": 24.3}, {"start": 25.8, "end": 54.9}, {"start": 55.0, "end": 80.2}]
TEXTS = [" Hello there.", " Thank you.", " "]


def make(probs=(0.01, 0.95, 0.02)):
    noise = FakeNoSpeech(list(probs))
    pipeline = FakePipeline(CHUNKS, TEXTS, probs_hook=noise.decoded)
    return pipeline, noise, whisper_progress.install(pipeline, noise)


def test_each_chunk_is_reported_as_it_is_decoded_with_its_time_and_share():
    pipeline, _, hook = make(probs=(0.01, 0.02, 0.03))
    seen = []
    hook.listen(on_share=lambda share: seen.append(("share", share)),
                on_text=lambda pieces: seen.append(("text", pieces)))
    result = pipeline.transcribe(None)
    assert seen[0] == ("text", [{"start": 0.031, "end": 24.3, "text": "Hello there."}])
    assert seen[1] == ("share", pytest.approx(1 / 3))
    assert ("share", pytest.approx(1.0)) in seen
    # The same times as the segments transcribe() returns.
    texts = [s for kind, s in seen if kind == "text"]
    assert [p[0]["start"] for p in texts] == [s["start"] for s in result["segments"][:2]]


def test_a_chunk_the_no_speech_check_will_drop_is_not_shown(monkeypatch):
    monkeypatch.setattr(no_speech, "THRESHOLD", 0.85)
    pipeline, _, hook = make()
    texts = []
    hook.listen(on_text=texts.append)
    pipeline.transcribe(None)
    assert [p[0]["text"] for p in texts] == ["Hello there."]


def test_without_a_threshold_every_chunk_with_words_is_shown(monkeypatch):
    monkeypatch.setattr(no_speech, "THRESHOLD", None)
    pipeline, _, hook = make()
    texts = []
    hook.listen(on_text=texts.append)
    pipeline.transcribe(None)
    assert [p[0]["text"] for p in texts] == ["Hello there.", "Thank you."]


def test_nobody_listening_changes_nothing():
    pipeline, _, hook = make()
    hook.listen()
    assert [s["text"] for s in pipeline.transcribe(None)["segments"]] == TEXTS


def test_other_calls_of_the_pipeline_pass_through():
    pipeline, _, _ = make()
    assert pipeline({"inputs": 1}) == {"plain": {"inputs": 1}}


def test_the_pipeline_keeps_its_type_for_isinstance():
    pipeline, _, _ = make()
    assert isinstance(pipeline, FakePipeline)


def test_a_pipeline_whose_class_cannot_be_swapped_is_left_alone():
    class Fixed:
        __slots__ = ("vad_model",)

        def __init__(self):
            self.vad_model = FakeVad(CHUNKS)

    pipeline = Fixed()
    hook = whisper_progress.install(pipeline, FakeNoSpeech([]))
    hook.listen(on_text=lambda pieces: None)
    assert type(pipeline) is Fixed
