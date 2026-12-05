"""Both diarizations of the pyannote pipeline as DataFrames.

whisperx's DiarizationPipeline returns only the regular diarization, in which
speakers overlap. pyannote also computes an exclusive one — one speaker at a
time, overlaps given to the most likely speaker — and recommends it for
merging with a transcription.
"""
import numpy as np
import pandas as pd
import torch

SAMPLE_RATE = 16000


def to_frame(annotation) -> pd.DataFrame:
    """pyannote Annotation → DataFrame with start, end and speaker per turn."""
    rows = [(turn.start, turn.end, speaker)
            for turn, _, speaker in annotation.itertracks(yield_label=True)]
    return pd.DataFrame(rows, columns=["start", "end", "speaker"])


# pyannote reports two steps, each counted from zero: segmentation, then the
# embeddings of its speakers. As shares of the whole by the time they take:
# segmentation is done in a second or two, the embeddings take the rest (a
# 38-minute meeting on a GPU, a 3-minute one on the CPU). whisperx's own halves
# made the share jump and the time left run out early.
_STEP_SHARES = {"segmentation": (0.0, 0.1), "embeddings": (0.1, 0.99)}


def progress_hook(on_share):
    """A pyannote pipeline hook that gives on_share the share of the whole
    diarization done, never going back."""
    last = [0.0]

    def hook(step_name, step_artifact, file=None, total=None, completed=None):
        if total and completed is not None:
            start, end = _STEP_SHARES.get(step_name, (0.0, 0.99))
            share = start + min(completed / total, 1.0) * (end - start)
            if share > last[0]:
                last[0] = share
                on_share(share)
    return hook


def diarize(diarize_model, audio: np.ndarray, on_share=None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Runs the pipeline of a whisperx DiarizationPipeline on 16 kHz mono audio,
    the way whisperx does. Returns (regular, exclusive) diarization.
    on_share(0…1) follows its progress."""
    hook = {"hook": progress_hook(on_share)} if on_share else {}
    output = diarize_model.model({
        "waveform": torch.from_numpy(audio[None, :]),
        "sample_rate": SAMPLE_RATE,
    }, **hook)
    return to_frame(output.speaker_diarization), to_frame(output.exclusive_speaker_diarization)
