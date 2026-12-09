"""A recording's calendar event: the event picked for a live recording, the
snapshot a link keeps (table recording_events) and the routes of
/transcripts/{id}/event. See docs/services/EventLinkService.md."""
import sqlite3
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_calendar_service, get_live_recording_service
from app.api.main import app
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services.calendar_service import CalendarService
from app.services.event_link_service import EventLinkService, EventNotCached, best_event
from app.services.transcript_storage_service import TranscriptStorageService

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)


def _vevent(uid, start, end, title, attendees=(), organizer=None):
    lines = ["BEGIN:VEVENT", f"UID:{uid}", f"DTSTART:{start}", f"DTEND:{end}", f"SUMMARY:{title}"]
    if organizer:
        lines.append(f"ORGANIZER;CN={organizer[0]}:mailto:{organizer[1]}")
    lines += [f"ATTENDEE;CN={name}:mailto:{email}" for name, email in attendees]
    return lines + ["END:VEVENT"]


def _feed(*events, name="Work"):
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", f"X-WR-CALNAME:{name}"]
    for event in events:
        lines += _vevent(*event) if isinstance(event, tuple) else _vevent(**event)
    return "\r\n".join(lines + ["END:VCALENDAR"]) + "\r\n"


STANDUP = dict(uid="standup@x", start="20261209T093000Z", end="20261209T100000Z", title="Standup",
               organizer=("Ann", "ann@x.org"), attendees=[("Ann", "ann@x.org"), ("Bob", "Bob@X.org")])
REVIEW = dict(uid="review@x", start="20261209T095000Z", end="20261209T110000Z", title="Design review")


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "db.sqlite")


@pytest.fixture
def calendars(db, tmp_path):
    return CalendarService(db_path=db, files_dir=tmp_path / "calendars", clock=lambda: NOW)


@pytest.fixture
def storage(db):
    return TranscriptStorageService(db_path=db)


@pytest.fixture
def links(storage, calendars):
    return EventLinkService(storage=storage, calendars=calendars)


def _recording(storage, started_at=None, ended_at=None, event=None, title="Meeting"):
    t = Transcript(audio_path="/rec/a.wav", language="en", title=title,
                   segments=[Segment(0.0, 2.0, "Hello", "SPEAKER_00")])
    return storage.save(t, started_at=started_at, ended_at=ended_at, event=event)


def _rows(db):
    with sqlite3.connect(db) as conn:
        return conn.execute("SELECT transcription_id, uid FROM recording_events ORDER BY transcription_id").fetchall()


# ── best_event: the most overlap ──────────────────────────────────────────────

def _e(uid, start, end, calendar_id="c1"):
    return {"calendar_id": calendar_id, "uid": uid, "start": start, "end": end, "title": uid,
            "organizer": None, "attendees": []}


def _at(text):
    return datetime.fromisoformat(text)


def test_no_event_when_none_overlaps():
    events = [_e("a", "2026-12-09T08:00:00+00:00", "2026-12-09T09:00:00+00:00")]
    assert best_event(events, _at("2026-12-09T10:00:00+00:00"), _at("2026-12-09T11:00:00+00:00")) is None
    assert best_event([], _at("2026-12-09T10:00:00+00:00"), _at("2026-12-09T11:00:00+00:00")) is None


def test_an_event_that_only_touches_the_recording_does_not_overlap_it():
    events = [_e("a", "2026-12-09T09:00:00+00:00", "2026-12-09T10:00:00+00:00")]
    assert best_event(events, _at("2026-12-09T10:00:00+00:00"), _at("2026-12-09T11:00:00+00:00")) is None


def test_the_event_with_the_most_overlap_wins():
    events = [_e("short", "2026-12-09T09:30:00+00:00", "2026-12-09T10:10:00+00:00"),
              _e("long", "2026-12-09T10:00:00+00:00", "2026-12-09T11:00:00+00:00")]
    picked = best_event(events, _at("2026-12-09T10:00:00+00:00"), _at("2026-12-09T10:45:00+00:00"))
    assert picked["uid"] == "long"


def test_a_tie_goes_to_the_earlier_start_then_the_list_order():
    start, end = _at("2026-12-09T10:00:00+00:00"), _at("2026-12-09T11:00:00+00:00")
    earlier = _e("earlier", "2026-12-09T09:00:00+00:00", "2026-12-09T12:00:00+00:00")
    later = _e("later", "2026-12-09T10:00:00+00:00", "2026-12-09T11:00:00+00:00")
    assert best_event([later, earlier], start, end)["uid"] == "earlier"
    first = _e("first", "2026-12-09T10:00:00+00:00", "2026-12-09T11:00:00+00:00", calendar_id="c1")
    second = _e("second", "2026-12-09T10:00:00+00:00", "2026-12-09T11:00:00+00:00", calendar_id="c2")
    assert best_event([first, second], start, end)["uid"] == "first"


def test_the_local_time_of_a_recording_is_compared_by_its_instant():
    # 10:15+01:00 is 09:15 UTC: inside the 09:00–10:00 UTC event, not the 10:00–11:00 one.
    events = [_e("nine", "2026-12-09T09:00:00+00:00", "2026-12-09T10:00:00+00:00"),
              _e("ten", "2026-12-09T10:00:00+00:00", "2026-12-09T11:00:00+00:00")]
    picked = best_event(events, _at("2026-12-09T10:15:00+01:00"), _at("2026-12-09T10:50:00+01:00"))
    assert picked["uid"] == "nine"


# ── The snapshot of a live recording ─────────────────────────────────────────

def test_a_live_recording_gets_the_event_it_overlaps_most(links, calendars):
    calendars.add("file", feed=_feed(STANDUP, REVIEW))
    snapshot = links.snapshot_for("2026-12-09T10:35:00+01:00", "2026-12-09T11:05:00+01:00")
    assert snapshot["uid"] == "standup@x"
    assert snapshot["title"] == "Standup"
    assert snapshot["calendar_name"] == "Work"
    assert snapshot["start"] == "2026-12-09T09:30:00+00:00"
    assert snapshot["organizer"] == {"name": "Ann", "email": "ann@x.org"}
    assert snapshot["attendees"] == [{"name": "Ann", "email": "ann@x.org"}, {"name": "Bob", "email": "Bob@X.org"}]


def test_no_snapshot_without_calendars_times_or_overlap(links, calendars):
    assert links.snapshot_for("2026-12-09T10:35:00+01:00", "2026-12-09T11:05:00+01:00") is None
    calendars.add("file", feed=_feed(STANDUP))
    assert links.snapshot_for(None, None) is None
    assert links.snapshot_for("2026-12-09T14:00:00+01:00", "2026-12-09T15:00:00+01:00") is None


def test_the_snapshot_is_saved_with_the_transcript(links, calendars, storage, db):
    calendars.add("file", feed=_feed(STANDUP))
    snapshot = links.snapshot_for("2026-12-09T10:35:00+01:00", "2026-12-09T11:05:00+01:00")
    tid = _recording(storage, "2026-12-09T10:35:00+01:00", "2026-12-09T11:05:00+01:00", event=snapshot)
    assert links.get(tid) == snapshot
    assert _rows(db) == [(tid, "standup@x")]


# ── Link, Change event, Unlink ───────────────────────────────────────────────

def test_link_takes_the_event_from_the_cache(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP, REVIEW))
    tid = _recording(storage)
    linked = links.link(tid, calendar["id"], "review@x", "2026-12-09T09:50:00+00:00")
    assert linked["title"] == "Design review"
    assert links.get(tid) == linked


def test_link_accepts_the_start_with_any_offset(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    assert links.link(tid, calendar["id"], "standup@x", "2026-12-09T10:30:00+01:00")["uid"] == "standup@x"


def test_change_event_replaces_the_snapshot(links, calendars, storage, db):
    calendar = calendars.add("file", feed=_feed(STANDUP, REVIEW))
    tid = _recording(storage)
    links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    links.link(tid, calendar["id"], "review@x", "2026-12-09T09:50:00+00:00")
    assert links.get(tid)["uid"] == "review@x"
    assert _rows(db) == [(tid, "review@x")]


def test_an_event_not_in_the_cache_is_refused(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    with pytest.raises(EventNotCached):
        links.link(tid, calendar["id"], "gone@x", "2026-12-09T09:30:00+00:00")
    with pytest.raises(EventNotCached):
        links.link(tid, calendar["id"], "standup@x", "2026-12-10T09:30:00+00:00")
    with pytest.raises(EventNotCached):
        links.link(tid, "no-such-calendar", "standup@x", "2026-12-09T09:30:00+00:00")
    assert links.get(tid) is None


def test_unlink_removes_the_link(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    links.unlink(tid)
    assert links.get(tid) is None
    links.unlink(tid)  # nothing to unlink: no error


# ── The snapshot outlives the calendar ───────────────────────────────────────

def test_the_snapshot_outlives_a_refresh_without_the_event(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    snapshot = links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    calendars.put_feed(calendar["id"], _feed(REVIEW))
    assert links.get(tid) == snapshot


def test_the_snapshot_outlives_the_calendar_and_its_cache(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    snapshot = links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    calendars.clear_cache()
    assert links.get(tid) == snapshot
    calendars.remove(calendar["id"])
    assert links.get(tid) == snapshot


def test_deleting_a_recording_deletes_its_link(links, calendars, storage, db):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    kept, gone = _recording(storage), _recording(storage)
    for tid in (kept, gone):
        links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    storage.delete(gone)
    assert _rows(db) == [(kept, "standup@x")]
    storage.clear()
    assert _rows(db) == []


def test_the_list_has_the_event_title(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    linked, plain = _recording(storage, title="A"), _recording(storage, title="B")
    links.link(linked, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    titles = {r["id"]: r["event_title"] for r in storage.list_all()}
    assert titles == {linked: "Standup", plain: None}


# ── Routes ───────────────────────────────────────────────────────────────────

@pytest.fixture
def client(tmp_path):
    import app.config as config
    calendars = CalendarService(db_path=config.DB_PATH, files_dir=tmp_path / "calendars", clock=lambda: NOW)
    storage = TranscriptStorageService(db_path=config.DB_PATH)
    app.dependency_overrides[get_calendar_service] = lambda: calendars
    try:
        yield TestClient(app), calendars, storage
    finally:
        app.dependency_overrides.pop(get_calendar_service, None)


def test_put_links_and_get_shows_the_event(client):
    http, calendars, storage = client
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    assert http.get(f"/transcripts/{tid}").json()["event"] is None

    r = http.put(f"/transcripts/{tid}/event",
                 json={"calendar_id": calendar["id"], "uid": "standup@x", "start": "2026-12-09T09:30:00+00:00"})
    assert r.status_code == 200, r.text
    expected = {"calendar_id": calendar["id"], "calendar_name": "Work", "uid": "standup@x", "title": "Standup",
                "start": "2026-12-09T09:30:00+00:00", "end": "2026-12-09T10:00:00+00:00",
                "organizer": {"name": "Ann", "email": "ann@x.org"},
                "attendees": [{"name": "Ann", "email": "ann@x.org"}, {"name": "Bob", "email": "Bob@X.org"}]}
    assert r.json() == expected
    assert http.get(f"/transcripts/{tid}").json()["event"] == expected
    listed = {item["id"]: item["event_title"] for item in http.get("/transcripts").json()}
    assert listed[tid] == "Standup"


def test_put_refuses_an_unknown_recording_or_event(client):
    http, calendars, storage = client
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    body = {"calendar_id": calendar["id"], "uid": "standup@x", "start": "2026-12-09T09:30:00+00:00"}
    assert http.put("/transcripts/999/event", json=body).status_code == 404
    gone = {**body, "uid": "gone@x"}
    r = http.put(f"/transcripts/{tid}/event", json=gone)
    assert r.status_code == 409
    assert http.put(f"/transcripts/{tid}/event", json={**body, "start": "not a time"}).status_code == 422


def test_delete_unlinks(client):
    http, calendars, storage = client
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    http.put(f"/transcripts/{tid}/event",
             json={"calendar_id": calendar["id"], "uid": "standup@x", "start": "2026-12-09T09:30:00+00:00"})
    assert http.delete(f"/transcripts/{tid}/event").status_code == 204
    assert http.get(f"/transcripts/{tid}").json()["event"] is None
    assert http.delete(f"/transcripts/{tid}/event").status_code == 204
    assert http.delete("/transcripts/999/event").status_code == 404


class _Idle:
    def is_recording(self):
        return False


def test_data_reset_deletes_the_links(client, tmp_path, monkeypatch):
    import app.config as config
    http, calendars, storage = client
    monkeypatch.setattr(config, "RECORDINGS_DIR", tmp_path / "recordings")
    monkeypatch.setattr(config, "SPEAKER_PHOTOS_DIR", tmp_path / "photos")
    app.dependency_overrides[get_live_recording_service] = lambda: _Idle()
    try:
        calendar = calendars.add("file", feed=_feed(STANDUP))
        tid = _recording(storage)
        http.put(f"/transcripts/{tid}/event",
                 json={"calendar_id": calendar["id"], "uid": "standup@x", "start": "2026-12-09T09:30:00+00:00"})
        assert http.post("/data/reset").status_code == 200
        _recording(storage)
        assert _rows(config.DB_PATH) == []
    finally:
        app.dependency_overrides.pop(get_live_recording_service, None)



def test_transcribing_again_keeps_the_link(links, calendars, storage):
    calendar = calendars.add("file", feed=_feed(STANDUP))
    tid = _recording(storage)
    snapshot = links.link(tid, calendar["id"], "standup@x", "2026-12-09T09:30:00+00:00")
    again = Transcript(audio_path="/rec/a.wav", language="en", segments=[Segment(0.0, 1.0, "Hi", "SPEAKER_00")])
    assert storage.replace(tid, again)
    assert links.get(tid) == snapshot
