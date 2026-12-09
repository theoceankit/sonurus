"""SQLite persistence for the transcription queue.

Jobs and queue settings live in the same database file as transcripts
(DB_PATH) but in their own tables (app/db/migrations.py). The queue survives a
restart; which job is running and whether the queue is paused are not
stored (see TranscriptionQueue for the state at start-up).
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime

from app.db.migrations import ensure_schema

_FIELDS = ("id", "audio_path", "title", "whisper_model", "language", "diarize", "status",
           "error", "error_code", "error_language", "created_at", "kind", "transcript_id",
           "started_at", "ended_at")
# What a job does: transcribe a new recording, transcribe a finished one again
# (transcript_id, replacing its transcript) or identify the speakers of a
# finished one transcribed without them (its text kept).
KINDS = ("transcribe", "transcribe_again", "identify_speakers")
# Jobs whose step times are kept, the newest.
STEP_TIMES_KEPT = 200
_EDITABLE = {"title", "whisper_model", "language", "diarize", "status", "error", "error_code", "error_language"}


# A job's columns as get() and list() read them: the live text only says
# whether there is one, it is read on its own (live_text()).
_COLUMNS = ", ".join(_FIELDS) + ", live_text IS NOT NULL AS has_live_text"


class JobStore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        ensure_schema(db_path)

    def _connect(self):
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    @staticmethod
    def _job(row) -> dict:
        return {**{f: row[f] for f in _FIELDS}, "diarize": bool(row["diarize"]),
                "has_live_text": bool(row["has_live_text"])}

    # ── Jobs ────────────────────────────────────────────────────────────────

    def add(self, audio_path: str, title: str, whisper_model: str, language: str | None,
            diarize: bool = True, kind: str = "transcribe", transcript_id: int | None = None,
            job_id: str | None = None, live_text: list[dict] | None = None,
            started_at: str | None = None, ended_at: str | None = None) -> dict:
        """job_id: the id a live recording took at its start (a new one
        otherwise). live_text: the text its light pass made, kept until the
        job goes (live_text()). started_at, ended_at: when a live recording
        started and was stopped, local ISO time with its offset; the
        transcript the job makes keeps them (None for an import)."""
        if kind not in KINDS:
            raise ValueError(f"kind must be one of {', '.join(KINDS)}")
        if (kind == "transcribe") != (transcript_id is None):
            raise ValueError("a job over a finished recording names it, a new one does not")
        job_id = job_id or str(uuid.uuid4())
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO transcription_jobs "
                "(id, position, audio_path, title, whisper_model, language, diarize, kind, transcript_id, created_at,"
                " live_text, started_at, ended_at) "
                "VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM transcription_jobs),"
                " ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (job_id, audio_path, title, whisper_model, language, int(diarize), kind, transcript_id,
                 datetime.now().isoformat(), None if live_text is None else json.dumps(live_text),
                 started_at, ended_at),
            )
        return self.get(job_id)

    def get(self, job_id: str) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(f"SELECT {_COLUMNS} FROM transcription_jobs WHERE id = ?", (job_id,)).fetchone()
        return self._job(row) if row else None

    def job_for_transcript(self, transcript_id: int) -> dict | None:
        """The job over a finished recording, if it has one (it has one at most)."""
        with self._connect() as conn:
            row = conn.execute(f"SELECT {_COLUMNS} FROM transcription_jobs WHERE transcript_id = ?",
                               (transcript_id,)).fetchone()
        return self._job(row) if row else None

    def list(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(f"SELECT {_COLUMNS} FROM transcription_jobs ORDER BY position").fetchall()
        return [self._job(r) for r in rows]

    def live_text(self, job_id: str) -> list[dict] | None:
        """The live text the job was added with, or None (no such job, or none)."""
        with self._connect() as conn:
            row = conn.execute("SELECT live_text FROM transcription_jobs WHERE id = ?", (job_id,)).fetchone()
        return None if row is None or row[0] is None else json.loads(row[0])

    def update(self, job_id: str, **fields) -> None:
        unknown = set(fields) - _EDITABLE
        if unknown:
            raise ValueError(f"Not editable: {', '.join(sorted(unknown))}")
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields)
        with self._connect() as conn:
            conn.execute(f"UPDATE transcription_jobs SET {cols} WHERE id = ?", (*fields.values(), job_id))

    def move_to_end(self, job_id: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE transcription_jobs "
                "SET position = (SELECT MAX(position) + 1 FROM transcription_jobs) WHERE id = ?",
                (job_id,),
            )

    def reorder(self, job_ids: list[str]) -> None:
        """Set the order of all jobs; job_ids must be exactly the current jobs."""
        with self._connect() as conn:
            current = {r[0] for r in conn.execute("SELECT id FROM transcription_jobs")}
            if len(job_ids) != len(set(job_ids)) or set(job_ids) != current:
                raise ValueError("job_ids must list every job in the queue exactly once")
            conn.executemany("UPDATE transcription_jobs SET position = ? WHERE id = ?",
                             [(i, job_id) for i, job_id in enumerate(job_ids)])

    def delete(self, job_id: str) -> bool:
        with self._connect() as conn:
            return conn.execute("DELETE FROM transcription_jobs WHERE id = ?", (job_id,)).rowcount > 0

    def reset_running(self) -> int:
        """A job left 'running' was interrupted (backend stopped): run it again."""
        with self._connect() as conn:
            return conn.execute(
                "UPDATE transcription_jobs SET status = 'waiting' WHERE status = 'running'"
            ).rowcount

    def clear(self) -> int:
        with self._connect() as conn:
            return conn.execute("DELETE FROM transcription_jobs").rowcount

    def audio_paths(self) -> set[str]:
        with self._connect() as conn:
            return {r[0] for r in conn.execute("SELECT audio_path FROM transcription_jobs")}

    # ── Step times ──────────────────────────────────────────────────────────

    def record_step_times(self, job: dict, device: str, steps: dict[str, float],
                          audio_seconds: float | None = None) -> None:
        """How long each step of a finished job took. Only the last
        STEP_TIMES_KEPT jobs are kept."""
        with self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO job_step_times "
                "(job_id, kind, device, whisper_model, diarize, audio_seconds, steps, finished_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (job["id"], job.get("kind", "transcribe"), device, job.get("whisper_model"),
                 int(job.get("diarize", True)), audio_seconds, json.dumps(steps), datetime.now().isoformat()),
            )
            conn.execute(
                "DELETE FROM job_step_times WHERE job_id NOT IN "
                "(SELECT job_id FROM job_step_times ORDER BY finished_at DESC, rowid DESC LIMIT ?)",
                (STEP_TIMES_KEPT,),
            )

    def recent_step_times(self, job: dict, device: str, limit: int = 10) -> list[dict[str, float]]:
        """{step: seconds} of the last `limit` finished jobs like this one: the
        same kind, device, Whisper model and diarize. Newest first."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT steps FROM job_step_times WHERE kind = ? AND device = ? AND whisper_model IS ? "
                "AND diarize = ? ORDER BY finished_at DESC, rowid DESC LIMIT ?",
                (job.get("kind", "transcribe"), device, job.get("whisper_model"), int(job.get("diarize", True)),
                 limit),
            ).fetchall()
        return [json.loads(r["steps"]) for r in rows]

    # ── Settings ────────────────────────────────────────────────────────────

    def get_setting(self, key: str, default: str) -> str:
        with self._connect() as conn:
            row = conn.execute("SELECT value FROM transcription_queue_settings WHERE key = ?",
                               (key,)).fetchone()
        return row[0] if row else default

    def set_setting(self, key: str, value: str) -> None:
        with self._connect() as conn:
            conn.execute("INSERT OR REPLACE INTO transcription_queue_settings (key, value) VALUES (?, ?)",
                         (key, value))
