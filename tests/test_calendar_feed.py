"""Reading an ICS feed (app/services/calendar_feed.py): the events of a window
around now, in UTC, recurrences expanded, without cancelled and all-day ones."""
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from app.services.calendar_feed import FeedError, parse_feed

FIXTURES = Path(__file__).parent / "fixtures" / "calendars"
NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)


def _read(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _feed(body: str, **headers) -> str:
    head = "".join(f"{k}:{v}\r\n" for k, v in headers.items())
    return f"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n{head}{body}END:VCALENDAR\r\n"


def _event(uid: str, start: str, end: str, summary: str = "Meeting", extra: str = "") -> str:
    return (f"BEGIN:VEVENT\r\nUID:{uid}\r\nDTSTAMP:20261209T100000Z\r\n{start}\r\n{end}\r\n"
            f"SUMMARY:{summary}\r\n{extra}END:VEVENT\r\n")


def _by_title(events):
    return {(e["title"], e["start"]) for e in events}


def test_the_name_of_the_calendar_comes_from_the_feed():
    name, _ = parse_feed(_read("google.ics"), NOW)
    assert name == "Work"


def test_a_feed_without_a_name_has_none():
    name, _ = parse_feed(_feed(_event("a", "DTSTART:20261201T100000Z", "DTEND:20261201T110000Z")), NOW)
    assert name is None


def test_recurrences_are_expanded_with_exceptions_and_moved_instances():
    _, events = parse_feed(_read("google.ics"), NOW)
    standups = sorted((e["start"], e["end"], e["title"]) for e in events if e["uid"] == "standup@google.com")
    # Berlin is UTC+1 in November and December; 16 November is excluded and
    # 23 November moved to 11:00.
    assert standups == [
        ("2026-11-02T08:00:00+00:00", "2026-11-02T08:30:00+00:00", "Standup"),
        ("2026-11-09T08:00:00+00:00", "2026-11-09T08:30:00+00:00", "Standup"),
        ("2026-11-23T10:00:00+00:00", "2026-11-23T10:30:00+00:00", "Standup (moved)"),
        ("2026-11-30T08:00:00+00:00", "2026-11-30T08:30:00+00:00", "Standup"),
        ("2026-12-07T08:00:00+00:00", "2026-12-07T08:30:00+00:00", "Standup"),
    ]


def test_cancelled_and_all_day_events_are_left_out():
    _, events = parse_feed(_read("google.ics"), NOW)
    titles = {e["title"] for e in events}
    assert "Cancelled sync" not in titles
    assert "Day off" not in titles


def test_only_events_from_sixty_days_back_to_a_day_ahead_are_kept():
    _, events = parse_feed(_read("google.ics"), NOW)
    titles = {e["title"] for e in events}
    assert "Too old" not in titles
    assert "Too late" not in titles
    assert "Tomorrow" in titles


def test_the_window_edges():
    feed = _feed(
        _event("before", "DTSTART:20261010T100000Z", "DTEND:20261010T110000Z", "Before")
        + _event("first", "DTSTART:20261010T130000Z", "DTEND:20261010T140000Z", "First")
        + _event("last", "DTSTART:20261210T110000Z", "DTEND:20261210T113000Z", "Last")
        + _event("after", "DTSTART:20261210T130000Z", "DTEND:20261210T140000Z", "After"))
    _, events = parse_feed(feed, NOW)
    assert {e["title"] for e in events} == {"First", "Last"}


def test_organizer_and_attendees_with_names_and_addresses():
    _, events = parse_feed(_read("google.ics"), NOW)
    review = next(e for e in events if e["uid"] == "review@google.com")
    assert review["start"] == "2026-12-01T14:00:00+00:00"
    assert review["end"] == "2026-12-01T15:00:00+00:00"
    assert review["organizer"] == {"name": "Anna Smith", "email": "anna@example.com"}
    assert review["attendees"] == [
        {"name": "Anna Smith", "email": "anna@example.com"},
        {"name": "Boris Ivanov", "email": "boris@example.com"},
        {"name": None, "email": "carl@example.com"},
    ]


def test_an_event_without_people_has_none():
    _, events = parse_feed(_feed(_event("a", "DTSTART:20261201T100000Z", "DTEND:20261201T110000Z")), NOW)
    assert events[0]["organizer"] is None
    assert events[0]["attendees"] == []


def test_outlook_time_zones_by_their_windows_names():
    name, events = parse_feed(_read("outlook.ics"), NOW)
    assert name == "Calendar"
    [planning] = events
    assert (planning["start"], planning["end"]) == ("2026-12-01T09:00:00+00:00", "2026-12-01T10:00:00+00:00")
    assert planning["organizer"] == {"name": "Petrov, Ivan", "email": "ivan.petrov@example.com"}
    assert planning["attendees"] == [{"name": "Maria Lopez", "email": "maria@example.com"}]


def test_a_time_zone_by_its_name_without_a_definition():
    feed = _feed(_event("a", "DTSTART;TZID=Asia/Tokyo:20261201T100000", "DTEND;TZID=Asia/Tokyo:20261201T110000"))
    _, events = parse_feed(feed, NOW)
    assert events[0]["start"] == "2026-12-01T01:00:00+00:00"


def test_floating_times_take_the_calendar_time_zone():
    feed = _feed(_event("a", "DTSTART:20261201T100000", "DTEND:20261201T110000"),
                 **{"X-WR-TIMEZONE": "America/New_York"})
    _, events = parse_feed(feed, NOW, local_tz=ZoneInfo("Asia/Tokyo"))
    assert events[0]["start"] == "2026-12-01T15:00:00+00:00"


def test_floating_times_without_a_calendar_time_zone_are_local():
    feed = _feed(_event("a", "DTSTART:20261201T100000", "DTEND:20261201T110000"))
    _, events = parse_feed(feed, NOW, local_tz=ZoneInfo("Asia/Tokyo"))
    assert events[0]["start"] == "2026-12-01T01:00:00+00:00"


def test_an_event_without_an_end_lasts_its_duration():
    feed = _feed(_event("a", "DTSTART:20261201T100000Z", "DURATION:PT45M"))
    _, events = parse_feed(feed, NOW)
    assert events[0]["end"] == "2026-12-01T10:45:00+00:00"


def test_an_event_without_a_title_has_an_empty_one():
    feed = _feed("BEGIN:VEVENT\r\nUID:a\r\nDTSTAMP:20261209T100000Z\r\nDTSTART:20261201T100000Z\r\n"
                 "DTEND:20261201T110000Z\r\nEND:VEVENT\r\n")
    _, events = parse_feed(feed, NOW)
    assert events[0]["title"] == ""


def test_events_come_in_order_of_start():
    _, events = parse_feed(_read("google.ics"), NOW)
    starts = [e["start"] for e in events]
    assert starts == sorted(starts)


@pytest.mark.parametrize("text", ["", "not a calendar", "<html><body>Sign in</body></html>",
                                  "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n"])
def test_a_broken_feed_is_refused(text):
    with pytest.raises(FeedError):
        parse_feed(text, NOW)


def test_a_calendar_without_events_is_not_broken():
    name, events = parse_feed(_feed("", **{"X-WR-CALNAME": "Empty"}), NOW)
    assert (name, events) == ("Empty", [])
