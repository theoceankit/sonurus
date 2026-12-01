"""The error_code of a failed job: what the UI turns into a short status and
advice. The raw message stays the job's error, for its log.

Imports nothing heavy: the pipeline child uses it after the ML imports may
have failed. Errors are known by their `job_error_code` attribute, so this
module needs none of their classes."""


class JobFailed(Exception):
    """A coded failure reported by the pipeline child: its code, message and
    language (of alignment_model_missing and language_not_supported)."""

    def __init__(self, code: str, message: str, language: str | None = None) -> None:
        self.job_error_code = code
        self.language = language
        super().__init__(message)

    @property
    def code(self) -> str:
        return self.job_error_code


def job_error_code(exc: BaseException) -> tuple[str, str | None] | None:
    """(error_code, error_language) of a failure, or None for one without a code."""
    code = getattr(exc, "job_error_code", None)
    if isinstance(code, str):
        language = getattr(exc, "language", None)
        return code, language if isinstance(language, str) else None
    return None
