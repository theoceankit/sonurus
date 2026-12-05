import torch
import numpy as np
from collections import defaultdict
from pyannote.audio import Model, Inference

from app.config import EMBEDDING_SUBFOLDER, EMBEDDING_SAMPLE_RATE, EMBEDDING_MIN_DURATION
from app.diarization_model import diarization_model_dir
from app.logger import get_logger
from app.services.voice_vector import voice_vector

log = get_logger("EmbeddingService")


class EmbeddingService:

    def __init__(self, device, sample_rate=EMBEDDING_SAMPLE_RATE, min_duration=EMBEDDING_MIN_DURATION):
        self.device = device
        self.sample_rate = sample_rate
        self.min_duration = min_duration

        # The app's own copy (app/diarization_model.py): a broken installation
        # fails here with DiarizationModelMissingError, before anything loads.
        model_dir = diarization_model_dir()
        log.info(f"Loading WeSpeaker embedding model (device={device})")
        try:
            model = Model.from_pretrained(str(model_dir), subfolder=EMBEDDING_SUBFOLDER)
            self.inference = Inference(model, window="whole")
            self.inference.to(torch.device(device))
        except (OSError, RuntimeError) as exc:
            raise RuntimeError(f"Failed to load the speaker embedding model: {exc}") from exc

    def extract_all(self, audio, diarize_segments, on_share=None):
        """Returns (aggregated_dict, segments_list) in a single pass of the model.
        on_share(0…1) as the turns are done."""
        segments = self._extract_segments(audio, diarize_segments, on_share)
        aggregated = self._aggregate_from_segments(segments)
        log.info(f"Extracted embeddings — {len(aggregated)} speakers, {len(segments)} segments")
        return aggregated, segments

    def _extract_segments(self, audio, diarize_segments, on_share=None):
        """Returns per-segment embeddings: [{"start", "end", "speaker", "embedding"}]."""
        result = []
        total = len(diarize_segments)

        for index, (_, row) in enumerate(diarize_segments.iterrows()):
            if on_share is not None and total:
                on_share(index / total)
            start = row["start"]
            end = row["end"]
            speaker = row["speaker"]

            if end - start < self.min_duration:
                continue

            emb = self._get_embedding(audio, start, end)

            if emb is not None:
                result.append({
                    "start": start,
                    "end": end,
                    "speaker": speaker,
                    "embedding": emb,
                })

        return result

    def _aggregate_from_segments(self, segment_embeddings):
        """Aggregates per-segment list into {speaker: voice}: the turns'
        embeddings weighted by the turns' durations (voice_vector)."""
        speaker_embeddings = defaultdict(list)
        speaker_durations = defaultdict(list)
        for item in segment_embeddings:
            speaker_embeddings[item["speaker"]].append(item["embedding"])
            speaker_durations[item["speaker"]].append(item["end"] - item["start"])
        return self._aggregate(speaker_embeddings, speaker_durations)

    def _get_embedding(self, audio, start, end):
        """Extracts the embedding of a single audio slice. Returns None if too short."""
        start_idx = int(start * self.sample_rate)
        end_idx = int(end * self.sample_rate)

        chunk = audio[start_idx:end_idx]

        if len(chunk) < self.sample_rate:
            return None

        waveform = torch.tensor(chunk).unsqueeze(0)

        emb = self.inference({
            "waveform": waveform,
            "sample_rate": self.sample_rate
        })

        return np.array(emb)

    @staticmethod
    def _aggregate(speaker_embeddings, speaker_durations=None):
        """Per-speaker embedding lists into {speaker: voice} (voice_vector)."""
        final_embeddings = {}

        for speaker, embs in speaker_embeddings.items():
            if len(embs) == 0:
                continue

            durations = speaker_durations.get(speaker) if speaker_durations else None
            final_embeddings[speaker] = voice_vector(embs, durations)

        return final_embeddings