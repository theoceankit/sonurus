"""Whisper's text chunk by chunk, as it is decoded, before transcribe() returns.

WhisperX's FasterWhisperPipeline.transcribe() takes the VAD's chunks from
vad_model.merge_chunks, then iterates self.__call__ over them: one output per
chunk, in order, a batch at a time. Its progress_callback gets only a share.

install() records the chunks from merge_chunks (as language_detection does,
an attribute on the VAD model instance in place of its static method) and
gives the pipeline a subclass whose __call__ passes the outputs through it:
the text of output i is chunk i's. A chunk the no-speech check will drop
(no_speech) is not shown, nor one with no words, so what is shown is what the
transcript will hold. Nothing changes for whoever is not listening.
"""
from app.logger import get_logger
from app.services import no_speech

log = get_logger("WhisperProgress")


class ChunkProgress:
    def __init__(self, noise):
        self._noise = noise
        self.chunks: list[dict] = []
        self._on_share = None
        self._on_text = None

    def listen(self, on_share=None, on_text=None) -> None:
        """on_share(share of the chunks done), on_text([{start, end, text}]) for
        each chunk until listen() is called again."""
        self._on_share = on_share
        self._on_text = on_text

    def _record(self, chunks):
        self.chunks = chunks
        return chunks

    def _tee(self, outputs):
        for index, out in enumerate(outputs):
            self._chunk(index, out)
            yield out

    def _chunk(self, index: int, out: dict) -> None:
        if index >= len(self.chunks):
            return
        if self._on_text is not None:
            text = out.get("text", "")
            if isinstance(text, list):
                text = text[0] if text else ""
            probs = self._noise.probs
            prob = probs[index] if index < len(probs) else None
            threshold = no_speech.THRESHOLD
            kept = threshold is None or prob is None or prob < threshold
            if kept and text.strip():
                chunk = self.chunks[index]
                self._on_text([{"start": round(chunk["start"], 3), "end": round(chunk["end"], 3),
                                "text": text.strip()}])
        if self._on_share is not None:
            self._on_share((index + 1) / len(self.chunks))


def install(pipeline, noise) -> ChunkProgress:
    """Hook a WhisperX pipeline whose CTranslate2 model `noise` (no_speech.install)
    wraps. A pipeline that cannot take the subclass reports nothing."""
    hook = ChunkProgress(noise)
    try:
        merge = pipeline.vad_model.merge_chunks
        base = type(pipeline)

        class Reporting(base):
            def __call__(self, *args, **kwargs):
                outputs = super().__call__(*args, **kwargs)
                # transcribe() iterates over its chunks; any other call passes.
                return hook._tee(outputs) if hasattr(outputs, "__next__") else outputs

        Reporting.__name__ = base.__name__
        Reporting.__qualname__ = base.__qualname__
        pipeline.__class__ = Reporting
        pipeline.vad_model.merge_chunks = lambda *a, **k: hook._record(merge(*a, **k))
    except (TypeError, AttributeError) as exc:
        log.warning(f"Text as it is transcribed is off: {exc}")
    return hook
