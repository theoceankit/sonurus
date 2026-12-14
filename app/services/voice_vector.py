"""One definition of a speaker's voice, wherever embeddings are averaged."""
import numpy as np


def voice_vector(embeddings, durations=None) -> np.ndarray | None:
    """The voice of several embeddings: each scaled to length 1, weighted by
    how many seconds it speaks for, averaged and scaled to length 1. None when
    there are none.

    Used for the voice resolve() compares (diarization turns and their
    durations), a profile's per-recording centroid and a voice's candidates
    (the turns the speaker holds most of and their durations, see
    TranscriptStorageService.get_embeddings_grouped_by_transcript). Without
    durations, or when they are all zero, every embedding weighs the same.
    """
    if len(embeddings) == 0:
        return None
    embs = np.asarray(embeddings, dtype=np.float64)
    unit = embs / np.maximum(np.linalg.norm(embs, axis=1, keepdims=True), 1e-12)
    weights = np.ones(len(embs)) if durations is None else np.clip(np.asarray(durations, dtype=np.float64), 0.0, None)
    if weights.sum() <= 0:
        weights = np.ones(len(embs))
    voice = (unit * weights[:, None]).sum(axis=0) / weights.sum()
    norm = float(np.linalg.norm(voice))
    return (voice / norm if norm > 1e-12 else np.zeros_like(voice)).astype(np.float32)


def cosine_similarity(a, b) -> np.ndarray:
    """Cosine similarity of every row of a with every row of b, shape
    (len(a), len(b)), as scikit-learn's: a zero vector is similar to nothing
    (0). In numpy, so the API process compares voices without loading
    scikit-learn."""
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    a_norm = np.linalg.norm(a, axis=1, keepdims=True)
    b_norm = np.linalg.norm(b, axis=1, keepdims=True)
    a = a / np.where(a_norm == 0, 1.0, a_norm)
    b = b / np.where(b_norm == 0, 1.0, b_norm)
    return a @ b.T
