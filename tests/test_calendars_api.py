"""/calendars: the calendars and the cache of their events. The backend never
sees a calendar's address: Electron fetches it and sends the feed (PUT
/calendars/{id}/feed) or says why it could not (POST /calendars/{id}/failure).
A calendar from a file keeps a copy in calendars/<id>.ics."""
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_calendar_service, get_live_recording_service
from app.api.main import app
from app.services.app_events import app_events
from app.services.calendar_service import CalendarService

FIXTURES = Path(__file__).parent / "fixtures" / "calendars"
NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)
GOOGLE = (FIXTURES / "google.ics").read_text(encoding="utf-8")
OUTLOOK = (FIXTURES / "outlook.ics").read_text(encoding="utf-8")


class _Clock:
    def __init__(self):
        self.now = NOW

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return _Clock()


@pytest.fixture
def files(tmp_path):
    return tmp_path / "calendars"


@pytest.fixture
def client(tmp_path, files, clock):
    import app.config as config
    service = CalendarService(db_path=config.DB_PATH, files_dir=files, clock=clock)
    app.dependency_overrides[get_calendar_service] = lambda: service
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_calendar_service, None)


@pytest.fixture
def events():
    seen = []
    leave = app_events.subscribe(seen.append)
    yield seen
    leave()


def _changes(events):
    return [e for e in events if e["type"] == "calendars_changed"]


def _add_url(client, **body):
    r = client.post("/calendars", json={"kind": "url", **body})
    assert r.status_code == 200, r.text
    return r.json()


def _add_file(client, feed=GOOGLE, **body):
    r = client.post("/calendars", json={"kind": "file", "feed": feed, **body})
    assert r.status_code == 200, r.text
    return r.json()


# ── The list ─────────────────────────────────────────────────────────────────

def test_there_are_no_calendars_at_first(client):
    assert client.get("/calendars").json() == []


def test_a_url_calendar_waits_for_its_first_feed(client):
    calendar = _add_url(client)
    assert calendar == {"id": calendar["id"], "kind": "url", "name": "", "refreshed_at": None, "error": None,
                        "events": 0}
    assert client.get("/calendars").json() == [calendar]


def test_a_url_calendar_takes_the_name_of_its_feed(client):
    calendar = _add_url(client)
    r = client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE})
    assert r.status_code == 200
    assert r.json()["name"] == "Work"
    assert r.json()["refreshed_at"] == "2026-12-09T12:00:00+00:00"
    assert r.json()["events"] == 7


def test_a_name_given_is_kept_over_the_feed_name(client):
    calendar = _add_url(client, name="Mine")
    assert client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE}).json()["name"] == "Mine"


def test_a_file_calendar_is_read_at_once_and_its_copy_kept(client, files):
    calendar = _add_file(client)
    assert calendar["kind"] == "file"
    assert calendar["name"] == "Work"
    assert calendar["events"] == 7
    assert calendar["refreshed_at"] == "2026-12-09T12:00:00+00:00"
    assert (files / f"{calendar['id']}.ics").read_text(encoding="utf-8") == GOOGLE


def test_a_broken_file_adds_no_calendar(client, files):
    r = client.post("/calendars", json={"kind": "file", "feed": "<html>no</html>"})
    assert r.status_code == 422
    assert client.get("/calendars").json() == []
    assert not files.exists() or list(files.iterdir()) == []


def test_a_file_calendar_needs_its_feed(client):
    assert client.post("/calendars", json={"kind": "file"}).status_code == 422


def test_a_url_calendar_takes_no_feed_when_added(client):
    assert client.post("/calendars", json={"kind": "url", "feed": GOOGLE}).status_code == 422


def test_calendars_keep_the_order_they_were_added_in(client):
    first = _add_url(client, name="First")
    second = _add_file(client, name="Second")
    third = _add_url(client, name="Third")
    assert [c["id"] for c in client.get("/calendars").json()] == [first["id"], second["id"], third["id"]]


def test_rename(client):
    calendar = _add_url(client)
    r = client.patch(f"/calendars/{calendar['id']}", json={"name": "  Team  "})
    assert r.status_code == 200
    assert r.json()["name"] == "Team"
    # A name set by hand stays over the feed's.
    assert client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE}).json()["name"] == "Team"


def test_a_blank_name_is_refused(client):
    calendar = _add_url(client)
    assert client.patch(f"/calendars/{calendar['id']}", json={"name": "  "}).status_code == 422


@pytest.mark.parametrize("call", [
    lambda c: c.patch("/calendars/nope", json={"name": "x"}),
    lambda c: c.delete("/calendars/nope"),
    lambda c: c.put("/calendars/nope/feed", json={"feed": GOOGLE}),
    lambda c: c.post("/calendars/nope/failure", json={"error": "HTTP 404"}),
    lambda c: c.post("/calendars/nope/refresh"),
])
def test_an_unknown_calendar_is_not_found(client, call):
    assert call(client).status_code == 404


# ── Refreshing ───────────────────────────────────────────────────────────────

def test_a_new_feed_replaces_the_events(client):
    calendar = _add_url(client)
    client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE})
    r = client.put(f"/calendars/{calendar['id']}/feed", json={"feed": OUTLOOK})
    assert r.json()["events"] == 1
    events = client.get("/calendars/events", params={"from": "2026-10-01T00:00:00Z", "to": "2026-12-31T00:00:00Z"})
    assert [e["title"] for e in events.json()] == ["Planning"]


def test_a_broken_feed_keeps_the_events_and_says_so(client, clock):
    calendar = _add_url(client)
    client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE})
    clock.now = datetime(2026, 12, 9, 12, 15, tzinfo=timezone.utc)
    r = client.put(f"/calendars/{calendar['id']}/feed", json={"feed": "<html>Sign in</html>"})
    assert r.status_code == 422
    [listed] = client.get("/calendars").json()
    assert listed["error"] == "The address did not give a calendar"
    assert listed["events"] == 7
    assert listed["refreshed_at"] == "2026-12-09T12:00:00+00:00"


def test_a_failure_keeps_the_events_and_a_success_clears_it(client):
    calendar = _add_url(client)
    client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE})
    r = client.post(f"/calendars/{calendar['id']}/failure", json={"error": "Could not connect"})
    assert r.status_code == 200
    assert r.json()["error"] == "Could not connect"
    assert r.json()["events"] == 7
    assert client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE}).json()["error"] is None


def test_a_long_failure_is_cut(client):
    calendar = _add_url(client)
    r = client.post(f"/calendars/{calendar['id']}/failure", json={"error": "x" * 1000})
    assert len(r.json()["error"]) <= 200


def test_a_file_calendar_is_read_again_from_its_copy(client, files, clock):
    calendar = _add_file(client)
    # Two weeks on: the window has moved, "Too late" (11 December) is in it now.
    clock.now = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
    r = client.post(f"/calendars/{calendar['id']}/refresh")
    assert r.status_code == 200
    assert r.json()["refreshed_at"] == "2026-12-23T12:00:00+00:00"
    events = client.get("/calendars/events", params={"from": "2026-12-11T00:00:00Z", "to": "2026-12-12T00:00:00Z"})
    assert [e["title"] for e in events.json()] == ["Too late"]


def test_a_file_calendar_whose_copy_is_gone_says_so(client, files):
    calendar = _add_file(client)
    (files / f"{calendar['id']}.ics").unlink()
    assert client.post(f"/calendars/{calendar['id']}/refresh").status_code == 422
    assert client.get("/calendars").json()[0]["error"] == "The file of the calendar is missing, add it again"


def test_a_url_calendar_is_refreshed_by_electron_not_here(client):
    calendar = _add_url(client)
    assert client.post(f"/calendars/{calendar['id']}/refresh").status_code == 409


def test_a_new_file_replaces_the_copy(client, files):
    calendar = _add_file(client)
    r = client.put(f"/calendars/{calendar['id']}/feed", json={"feed": OUTLOOK})
    assert r.status_code == 200
    assert (files / f"{calendar['id']}.ics").read_text(encoding="utf-8") == OUTLOOK


# ── Events ───────────────────────────────────────────────────────────────────

def test_events_of_a_stretch_of_time_from_every_calendar(client):
    work = _add_file(client)
    other = _add_file(client, feed=OUTLOOK)
    r = client.get("/calendars/events", params={"from": "2026-12-01T00:00:00Z", "to": "2026-12-02T00:00:00Z"})
    assert r.status_code == 200
    assert r.json() == [
        {"calendar_id": other["id"], "uid": "040000008200E00074C5B7101A82E0080000000010", "title": "Planning",
         "start": "2026-12-01T09:00:00+00:00", "end": "2026-12-01T10:00:00+00:00",
         "organizer": {"name": "Petrov, Ivan", "email": "ivan.petrov@example.com"},
         "attendees": [{"name": "Maria Lopez", "email": "maria@example.com"}]},
        {"calendar_id": work["id"], "uid": "review@google.com", "title": "Design review",
         "start": "2026-12-01T14:00:00+00:00", "end": "2026-12-01T15:00:00+00:00",
         "organizer": {"name": "Anna Smith", "email": "anna@example.com"},
         "attendees": [{"name": "Anna Smith", "email": "anna@example.com"},
                       {"name": "Boris Ivanov", "email": "boris@example.com"},
                       {"name": None, "email": "carl@example.com"}]},
    ]


def test_events_that_overlap_the_stretch_are_included(client):
    _add_file(client)
    # The review runs 14:00 to 15:00 UTC.
    r = client.get("/calendars/events", params={"from": "2026-12-01T14:30:00Z", "to": "2026-12-01T14:40:00Z"})
    assert [e["title"] for e in r.json()] == ["Design review"]


def test_event_times_in_any_offset(client):
    _add_file(client)
    r = client.get("/calendars/events", params={"from": "2026-12-01T15:30:00+01:00", "to": "2026-12-01T15:40:00+01:00"})
    assert [e["title"] for e in r.json()] == ["Design review"]


@pytest.mark.parametrize("params", [{}, {"from": "2026-12-01T00:00:00Z"}, {"from": "x", "to": "y"},
                                    {"from": "2026-12-01T00:00:00", "to": "2026-12-02T00:00:00"}])
def test_events_need_a_stretch_with_offsets(client, params):
    assert client.get("/calendars/events", params=params).status_code == 422


# ── Removing ─────────────────────────────────────────────────────────────────

def test_remove_takes_the_events_and_the_copy(client, files):
    calendar = _add_file(client)
    assert client.delete(f"/calendars/{calendar['id']}").status_code == 204
    assert client.get("/calendars").json() == []
    r = client.get("/calendars/events", params={"from": "2026-01-01T00:00:00Z", "to": "2027-01-01T00:00:00Z"})
    assert r.json() == []
    assert not (files / f"{calendar['id']}.ics").exists()


# ── Events of the app ────────────────────────────────────────────────────────

def test_every_change_is_told(client, events):
    calendar = _add_url(client)
    client.put(f"/calendars/{calendar['id']}/feed", json={"feed": GOOGLE})
    client.post(f"/calendars/{calendar['id']}/failure", json={"error": "Timed out"})
    client.patch(f"/calendars/{calendar['id']}", json={"name": "New"})
    client.delete(f"/calendars/{calendar['id']}")
    assert _changes(events) == [{"type": "calendars_changed"}] * 5


# ── Data reset ───────────────────────────────────────────────────────────────

class _Idle:
    def is_recording(self):
        return False


def test_data_reset_clears_the_events_but_keeps_the_calendars(client, files, events, monkeypatch, tmp_path):
    import app.config as config
    monkeypatch.setattr(config, "RECORDINGS_DIR", tmp_path / "recordings")
    monkeypatch.setattr(config, "SPEAKER_PHOTOS_DIR", tmp_path / "photos")
    app.dependency_overrides[get_live_recording_service] = lambda: _Idle()
    try:
        url = _add_url(client, name="Work")
        client.put(f"/calendars/{url['id']}/feed", json={"feed": GOOGLE})
        client.post(f"/calendars/{url['id']}/failure", json={"error": "Timed out"})
        file = _add_file(client, feed=OUTLOOK)
        events.clear()

        assert client.post("/data/reset").status_code == 200

        listed = client.get("/calendars").json()
        assert [(c["id"], c["name"], c["events"], c["refreshed_at"], c["error"]) for c in listed] == [
            (url["id"], "Work", 0, None, None), (file["id"], "Calendar", 0, None, None)]
        assert (files / f"{file['id']}.ics").exists()
        assert _changes(events) == [{"type": "calendars_changed"}]
    finally:
        app.dependency_overrides.pop(get_live_recording_service, None)
