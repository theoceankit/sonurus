"""The steps of a transcription job: what the queue shows while each runs, and
the order they run in.

The pipeline reports a step by its text (TranscriptionQueue puts the text in
its snapshot as it is); the progress of the job (job_progress) knows a step
by its key. Imports nothing heavy: the pipeline's child process and the
queue both read it.
"""

LOADING = "Loading models…"
TRANSCRIBING = "Transcribing audio…"
ALIGNING = "Aligning words…"
IDENTIFYING = "Identifying speakers…"
RECOGNIZING = "Recognizing voices…"
BUILDING = "Building transcript…"
SAVING = "Saving to database…"

KEYS = {
    LOADING: "load",
    TRANSCRIBING: "transcribe",
    ALIGNING: "align",
    IDENTIFYING: "diarize",
    RECOGNIZING: "voices",
    BUILDING: "build",
    SAVING: "save",
}


def steps_of(kind: str, diarize: bool) -> list[str]:
    """The keys of the steps a job runs, in order. Identifying the speakers of
    a finished recording runs no Whisper; a job without speakers runs neither
    diarization nor voices."""
    if kind == "identify_speakers":
        return ["load", "align", "diarize", "voices", "build", "save"]
    middle = ["diarize", "voices"] if diarize else []
    return ["load", "transcribe", "align", *middle, "build", "save"]
