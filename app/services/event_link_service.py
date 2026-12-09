"""The calendar event a recording is of. A link keeps a snapshot of the event
(table recording_events, written by TranscriptStorageService), so it outlives
the event, its calendar and the cache of events. See
docs/services/EventLinkService.md.

A live recording is linked when its transcript is first saved, to the cached
event it overlaps most (snapshot_for). The user links any recording by hand to
an event of the cache (link), changes it the same way, or unlinks it."""
from datetime import datetime, timedelta

from app.logger import get_logger
from app.services.calendar_service import DEFAULT_NAME, CalendarNotFound, CalendarService
from app.services.transcript_storage_service import TranscriptStorageService

log = get_logger("EventLinks")


class RecordingNotFound(Exception):
    pass


class EventNotCached(Exception):
    """The event asked for is not among the cached events (any more)."""


def _moment(text: str) -> datetime:
    return datetime.fromisoformat(text)


def best_event(events: list[dict], start: datetime, end: datetime) -> dict | None:
    """The event that overlaps [start, end) most, or None if none overlaps it
    (one that only touches it does not). A tie goes to the event that starts
    first, then to the first in the list. Times are compared as instants."""
    best, best_overlap, best_start = None, timedelta(0), None
    for event in events:
        event_start, event_end = _moment(event["start"]), _moment(event["end"])
        overlap = min(end, event_end) - max(start, event_start)
        if overlap <= timedelta(0):
            continue
        if overlap > best_overlap or (overlap == best_overlap and event_start < best_start):
            best, best_overlap, best_start = event, overlap, event_start
    return best


class EventLinkService:
    def __init__(self, storage: TranscriptStorageService, calendars: CalendarService):
        self.storage = storage
        self.calendars = calendars

    def _snapshot(self, event: dict) -> dict:
        try:
            calendar_name = self.calendars.get(event["calendar_id"])["name"] or DEFAULT_NAME
        except CalendarNotFound:
            calendar_name = DEFAULT_NAME
        return {"calendar_id": event["calendar_id"], "calendar_name": calendar_name, "uid": event["uid"],
                "title": event["title"], "start": event["start"], "end": event["end"],
                "organizer": event["organizer"], "attendees": event["attendees"]}

    def snapshot_for(self, started_at: str | None, ended_at: str | None) -> dict | None:
        """The snapshot of the cached event a live recording made from
        started_at to ended_at (ISO 8601 with offset) overlaps most, or None:
        no times (an import), no calendar, no overlap."""
        if not started_at or not ended_at:
            return None
        start, end = _moment(started_at), _moment(ended_at)
        event = best_event(self.calendars.events_between(start, end), start, end)
        return self._snapshot(event) if event else None

    def get(self, transcript_id: int) -> dict | None:
        return self.storage.get_event(transcript_id)

    def link(self, transcript_id: int, calendar_id: str, uid: str, start: str) -> dict:
        """Link the recording to the cached event (calendar_id, uid, start), in
        place of the one it had. start may have any offset: an occurrence of a
        recurring event is told by its instant."""
        if not self.storage.exists(transcript_id):
            raise RecordingNotFound(transcript_id)
        moment = _moment(start)
        if moment.tzinfo is None:
            raise ValueError("start needs its offset")
        found = [e for e in self.calendars.events_between(moment, moment + timedelta(seconds=1))
                 if e["calendar_id"] == calendar_id and e["uid"] == uid and _moment(e["start"]) == moment]
        if not found:
            raise EventNotCached(uid)
        snapshot = self._snapshot(found[0])
        if not self.storage.set_event(transcript_id, snapshot):
            raise RecordingNotFound(transcript_id)
        return snapshot

    def unlink(self, transcript_id: int) -> None:
        if not self.storage.exists(transcript_id):
            raise RecordingNotFound(transcript_id)
        self.storage.remove_event(transcript_id)
        log.info(f"Transcription {transcript_id} unlinked from its calendar event")
