"""Reading an ICS feed: the calendar's name and its events of a window around
now, for the calendar cache (app/services/calendar_service.py). Pure: no
database, no files, no network.

Recurring events are expanded (RRULE, RDATE, EXDATE and moved instances, by
recurring-ical-events). Cancelled events and all-day ones are left out: an
all-day event is no meeting a recording could be of. Times come out in UTC
as ISO 8601 ("2026-12-01T09:00:00+00:00"), so they sort as text. A time with a
zone (TZID, by its VTIMEZONE or by name) keeps its instant; a floating one
takes the calendar's X-WR-TIMEZONE, else the computer's own zone."""
from datetime import date, datetime, timedelta, timezone, tzinfo

import icalendar
import recurring_ical_events
import x_wr_timezone

# The events kept: the recordings a calendar may be linked to are recent, and a
# meeting may be recorded a little ahead of its start.
WINDOW_BACK = timedelta(days=60)
WINDOW_AHEAD = timedelta(days=1)


class FeedError(Exception):
    """The text is no calendar (an error page, a cut download, another format)."""


def parse_feed(text: str, now: datetime, local_tz: tzinfo | None = None) -> tuple[str | None, list[dict]]:
    """(name, events) of the feed. name is X-WR-CALNAME, None without one. Each
    event: {uid, start, end, title, organizer, attendees}, organizer
    {name, email} or None, attendees [{name, email}], in order of start.
    Raises FeedError for a text that is no calendar."""
    calendar = _calendar(text)
    name = _text(calendar.get("X-WR-CALNAME")) or None
    tz = local_tz or datetime.now().astimezone().tzinfo
    calendar = _with_floating_times_zoned(calendar, tz)
    start, end = now - WINDOW_BACK, now + WINDOW_AHEAD
    try:
        occurrences = recurring_ical_events.of(calendar).between(start, end)
    except Exception as exc:
        raise FeedError(f"Unreadable events: {exc}") from exc
    events = []
    for event in occurrences:
        row = _event(event, tz)
        if row is not None and row["end"] > _iso(start) and row["start"] < _iso(end):
            events.append(row)
    events.sort(key=lambda e: (e["start"], e["uid"]))
    return name, events


def _calendar(text: str):
    if not text or "BEGIN:VCALENDAR" not in text.upper():
        raise FeedError("Not a calendar")
    try:
        calendar = icalendar.Calendar.from_ical(text)
    except Exception as exc:
        raise FeedError(f"Not a calendar: {exc}") from exc
    if calendar.name != "VCALENDAR":
        raise FeedError("Not a calendar")
    return calendar


def _with_floating_times_zoned(calendar, tz: tzinfo):
    """X-WR-TIMEZONE (Google) gives floating and UTC times the calendar's zone;
    without it, floating times stay floating and _utc() reads them in tz."""
    try:
        return x_wr_timezone.to_standard(calendar)
    except Exception as exc:
        raise FeedError(f"Unreadable time zone: {exc}") from exc


def _event(event, tz: tzinfo) -> dict | None:
    if str(event.get("STATUS", "")).upper() == "CANCELLED":
        return None
    start = event.get("DTSTART")
    if start is None:
        return None
    start = start.dt
    if not isinstance(start, datetime):
        return None  # all day
    end = event.get("DTEND")
    if end is not None:
        end = end.dt
    elif event.get("DURATION") is not None:
        end = start + event.get("DURATION").dt
    else:
        end = start
    if not isinstance(end, datetime):
        return None
    return {
        "uid": _text(event.get("UID")),
        "start": _iso(_utc(start, tz)),
        "end": _iso(_utc(end, tz)),
        "title": _text(event.get("SUMMARY")),
        "organizer": _person(event.get("ORGANIZER")),
        "attendees": [p for p in (_person(a) for a in _list(event.get("ATTENDEE"))) if p is not None],
    }


def _utc(moment: datetime, tz: tzinfo) -> datetime:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=tz)
    return moment.astimezone(timezone.utc)


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def _list(value) -> list:
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _person(value) -> dict | None:
    if value is None:
        return None
    address = str(value).strip()
    if address.lower().startswith("mailto:"):
        address = address[len("mailto:"):]
    name = value.params.get("CN") if hasattr(value, "params") else None
    name = _text(name).strip().strip('"') or None
    if not address and not name:
        return None
    return {"name": name, "email": address or None}


def _text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return str(value)
