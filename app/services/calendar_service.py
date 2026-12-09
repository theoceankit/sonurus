"""Calendars and the cache of their events (tables calendars and
calendar_events, schema in app/db/migrations.py). See
docs/services/CalendarService.md.

A calendar is of an address ('url') or of a file ('file'). The backend never
holds the address: Electron keeps it encrypted, fetches the feed and hands it
over (put_feed) or says why it could not (fail). A file's copy lives in
files_dir as <id>.ics and is read again on refresh(), so its window of events
moves on as the one of an address does. Every change is told as
calendars_changed (app/services/app_events.py)."""
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

from app.db.migrations import ensure_schema
from app.logger import get_logger
from app.services.app_events import app_events
from app.services.calendar_feed import FeedError, parse_feed

log = get_logger("Calendars")

# Shown when a calendar has no name of its own and its feed gave none.
DEFAULT_NAME = "Calendar"
# The text of an error kept for the UI.
ERROR_LENGTH = 200

NOT_A_CALENDAR = "The address did not give a calendar"
NOT_A_CALENDAR_FILE = "The file is not a calendar"
FILE_MISSING = "The file of the calendar is missing, add it again"


class CalendarNotFound(Exception):
    pass


class CalendarRefused(Exception):
    """A request the calendar cannot take: a broken feed (kind "feed") or a
    refresh of a calendar Electron refreshes (kind "kind")."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat()


class CalendarService:
    def __init__(self, db_path: str, files_dir: Path, clock=lambda: datetime.now(timezone.utc), events=app_events):
        self.db_path = db_path
        self.files_dir = Path(files_dir)
        self.clock = clock
        self.events = events
        # One refresh of a calendar at a time: the API and Electron may overlap.
        self._lock = threading.Lock()
        ensure_schema(db_path)

    def _connect(self):
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def _changed(self) -> None:
        self.events.publish({"type": "calendars_changed"})

    def _file(self, calendar_id: str) -> Path:
        return self.files_dir / f"{calendar_id}.ics"

    # ── Reading ──────────────────────────────────────────────────────────────

    def all(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute("""
                SELECT c.*, (SELECT COUNT(*) FROM calendar_events e WHERE e.calendar_id = c.id) AS events
                FROM calendars c ORDER BY position
            """).fetchall()
        return [self._row(r) for r in rows]

    def get(self, calendar_id: str) -> dict:
        with self._connect() as conn:
            row = conn.execute("""
                SELECT c.*, (SELECT COUNT(*) FROM calendar_events e WHERE e.calendar_id = c.id) AS events
                FROM calendars c WHERE id = ?
            """, (calendar_id,)).fetchone()
        if row is None:
            raise CalendarNotFound(calendar_id)
        return self._row(row)

    @staticmethod
    def _row(row) -> dict:
        return {"id": row["id"], "kind": row["kind"], "name": row["name"], "refreshed_at": row["refreshed_at"],
                "error": row["error"], "events": row["events"]}

    def events_between(self, start: datetime, end: datetime) -> list[dict]:
        """Events of every calendar that overlap [start, end), in order of start."""
        with self._connect() as conn:
            rows = conn.execute("""
                SELECT e.* FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id
                WHERE e.start < ? AND e.end > ?
                ORDER BY e.start, c.position, e.uid
            """, (_iso(end), _iso(start))).fetchall()
        return [{"calendar_id": r["calendar_id"], "uid": r["uid"], "title": r["title"], "start": r["start"],
                 "end": r["end"], "organizer": json.loads(r["organizer"]) if r["organizer"] else None,
                 "attendees": json.loads(r["attendees"])} for r in rows]

    # ── Changing ─────────────────────────────────────────────────────────────

    def add(self, kind: str, name: str | None = None, feed: str | None = None) -> dict:
        """A new calendar, last in the list. A file's feed is read at once and a
        broken one adds nothing (CalendarRefused); an address waits for
        Electron's first put_feed()."""
        calendar_id = str(uuid.uuid4())
        name = (name or "").strip()
        parsed = None
        if kind == "file":
            parsed = self._parse(feed or "", NOT_A_CALENDAR_FILE)
        with self._lock:
            if parsed is not None:
                self.files_dir.mkdir(parents=True, exist_ok=True)
                self._file(calendar_id).write_text(feed, encoding="utf-8")
            try:
                with self._connect() as conn:
                    position = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM calendars").fetchone()[0]
                    conn.execute(
                        "INSERT INTO calendars (id, kind, name, position, added_at) VALUES (?, ?, ?, ?, ?)",
                        (calendar_id, kind, name, position, _iso(self.clock())))
                    if parsed is not None:
                        self._store(conn, calendar_id, parsed)
            except BaseException:
                self._file(calendar_id).unlink(missing_ok=True)
                raise
        log.info(f"Calendar {calendar_id} added ({kind})")
        self._changed()
        return self.get(calendar_id)

    def rename(self, calendar_id: str, name: str) -> dict:
        with self._connect() as conn:
            if conn.execute("UPDATE calendars SET name = ? WHERE id = ?", (name.strip(), calendar_id)).rowcount == 0:
                raise CalendarNotFound(calendar_id)
        self._changed()
        return self.get(calendar_id)

    def remove(self, calendar_id: str) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("DELETE FROM calendar_events WHERE calendar_id = ?", (calendar_id,))
                if conn.execute("DELETE FROM calendars WHERE id = ?", (calendar_id,)).rowcount == 0:
                    raise CalendarNotFound(calendar_id)
            self._file(calendar_id).unlink(missing_ok=True)
        log.info(f"Calendar {calendar_id} removed")
        self._changed()

    def put_feed(self, calendar_id: str, feed: str) -> dict:
        """The calendar's events become those of feed (a file's copy is
        replaced too). A broken feed keeps the events, keeps the error and
        raises CalendarRefused."""
        calendar = self.get(calendar_id)
        message = NOT_A_CALENDAR_FILE if calendar["kind"] == "file" else NOT_A_CALENDAR
        try:
            parsed = self._parse(feed, message)
        except CalendarRefused:
            self.fail(calendar_id, message)
            raise
        with self._lock:
            if calendar["kind"] == "file":
                self.files_dir.mkdir(parents=True, exist_ok=True)
                self._file(calendar_id).write_text(feed, encoding="utf-8")
            with self._connect() as conn:
                self._store(conn, calendar_id, parsed)
        self._changed()
        return self.get(calendar_id)

    def fail(self, calendar_id: str, error: str) -> dict:
        """The last refresh failed: the events stay, the error is shown."""
        error = " ".join(error.split())[:ERROR_LENGTH] or "Refresh failed"
        with self._connect() as conn:
            if conn.execute("UPDATE calendars SET error = ? WHERE id = ?", (error, calendar_id)).rowcount == 0:
                raise CalendarNotFound(calendar_id)
        log.info(f"Calendar {calendar_id} not refreshed: {error}")
        self._changed()
        return self.get(calendar_id)

    def refresh(self, calendar_id: str) -> dict:
        """A file's calendar read again from its copy. A calendar of an address
        is refreshed by Electron, which holds the address (CalendarRefused)."""
        calendar = self.get(calendar_id)
        if calendar["kind"] != "file":
            raise CalendarRefused("kind", "Calendars of an address are refreshed by the app")
        try:
            feed = self._file(calendar_id).read_text(encoding="utf-8")
        except OSError:
            self.fail(calendar_id, FILE_MISSING)
            raise CalendarRefused("feed", FILE_MISSING)
        return self.put_feed(calendar_id, feed)

    def clear_cache(self) -> None:
        """Settings → Data → Reset: the events go, the calendars stay as added
        (with their addresses in Electron and their files), unrefreshed."""
        with self._lock:
            with self._connect() as conn:
                conn.execute("DELETE FROM calendar_events")
                conn.execute("UPDATE calendars SET refreshed_at = NULL, error = NULL")
        self._changed()

    # ── Inside ───────────────────────────────────────────────────────────────

    def _parse(self, feed: str, message: str):
        try:
            return parse_feed(feed, self.clock())
        except FeedError as exc:
            log.info(f"Calendar feed refused: {exc}")
            raise CalendarRefused("feed", message)

    def _store(self, conn, calendar_id: str, parsed) -> None:
        name, events = parsed
        conn.execute("DELETE FROM calendar_events WHERE calendar_id = ?", (calendar_id,))
        conn.executemany(
            "INSERT OR IGNORE INTO calendar_events (calendar_id, uid, start, end, title, organizer, attendees) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            [(calendar_id, e["uid"], e["start"], e["end"], e["title"],
              json.dumps(e["organizer"]) if e["organizer"] else None, json.dumps(e["attendees"]))
             for e in events])
        conn.execute("UPDATE calendars SET refreshed_at = ?, error = NULL, "
                     "name = CASE WHEN name = '' THEN ? ELSE name END WHERE id = ?",
                     (_iso(self.clock()), name or "", calendar_id))
