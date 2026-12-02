"""Highlights of a transcript in the database and through the API: they keep
their words through edits of the text and changes of speakers, go with a
deleted paragraph or recording, and with a recording transcribed again."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_memory_service, get_storage_service, get_transcription_queue
from app.api.main import app
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services.job_store import JobStore
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import HighlightRefused, TranscriptStorageService
from app.services.transcription_queue import TranscriptionQueue
from queue_helpers import Runner

ANNA, BORIS = "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"


def _seg(start, text, speaker=ANNA):
    return Segment(start, start + 1.0, text, "SPEAKER_00", speaker_resolved=speaker)


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "sonorus.db")


@pytest.fixture
def storage(db):
    return TranscriptStorageService(db_path=db)


@pytest.fixture
def rec(storage, tmp_path):
    """Three paragraphs: two of Anna's, one of Boris's."""
    return storage.save(Transcript(audio_path=str(tmp_path / "a.wav"), language="en", title="Weekly", segments=[
        _seg(0.0, "We meet on Monday at ten."),
        _seg(2.0, "Bring the budget for the spring."),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]))


def _pieces(highlight):
    return [(p["segment_start"], p["first_word"], p["last_word"]) for p in highlight["pieces"]]


def test_a_new_database_has_a_table_of_highlights(db, storage):
    with sqlite3.connect(db) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(highlights)")}
    assert {"id", "transcription_id", "from_segment_id", "from_word", "to_segment_id", "to_word", "comment"} <= columns


def test_a_highlight_across_paragraphs_lies_in_pieces(storage, rec):
    highlights, kept = storage.add_highlight(rec, (0.0, 4), (4.0, 1))
    assert kept == highlights[0]["id"]
    assert len(highlights) == 1 and highlights[0]["comment"] is None
    assert _pieces(highlights[0]) == [(0.0, 4, 5), (2.0, 0, 5), (4.0, 0, 1)]
    assert storage.highlights(rec) == highlights


def test_the_ends_may_come_in_either_order(storage, rec):
    highlights, _ = storage.add_highlight(rec, (2.0, 1), (0.0, 5))
    assert _pieces(highlights[0]) == [(0.0, 5, 5), (2.0, 0, 1)]


def test_adding_over_a_highlight_merges_and_keeps_its_id(storage, rec):
    first, id1 = storage.add_highlight(rec, (0.0, 0), (0.0, 1))
    storage.set_highlight_comment(rec, first[0]["id"], "Who?")
    second, _ = storage.add_highlight(rec, (0.0, 4), (0.0, 5))
    storage.set_highlight_comment(rec, second[1]["id"], "When?")
    merged, kept = storage.add_highlight(rec, (0.0, 1), (0.0, 4))
    assert len(merged) == 1 and kept == merged[0]["id"] == first[0]["id"]
    assert merged[0]["comment"] == "Who?\n\nWhen?"
    assert _pieces(merged[0]) == [(0.0, 0, 5)]


def test_removing_words_cuts_a_highlight(storage, rec):
    highlights, kept = storage.add_highlight(rec, (0.0, 0), (2.0, 5))
    storage.set_highlight_comment(rec, kept, "Plan")
    left = storage.remove_highlight_words(rec, (0.0, 5), (2.0, 1))
    assert [(_pieces(h), h["comment"]) for h in left] == [
        ([(0.0, 0, 4)], "Plan"),
        ([(2.0, 2, 5)], None),
    ]
    assert left[0]["id"] == kept


def test_a_comment_is_set_cleared_and_goes_with_its_highlight(storage, rec):
    _, kept = storage.add_highlight(rec, (0.0, 0), (0.0, 1))
    assert storage.set_highlight_comment(rec, kept, "Line one\nLine two")
    assert storage.highlights(rec)[0]["comment"] == "Line one\nLine two"
    assert storage.set_highlight_comment(rec, kept, "  ")
    assert storage.highlights(rec)[0]["comment"] is None
    assert storage.delete_highlight(rec, kept)
    assert storage.highlights(rec) == []
    assert not storage.delete_highlight(rec, kept)
    assert not storage.set_highlight_comment(rec, kept, "Gone")


def test_words_out_of_a_paragraph_are_refused(storage, rec):
    with pytest.raises(HighlightRefused):
        storage.add_highlight(rec, (0.0, 0), (0.0, 6))
    with pytest.raises(HighlightRefused):
        storage.add_highlight(rec, (9.0, 0), (9.0, 0))


def test_editing_a_paragraph_keeps_the_words_left_as_they_were(storage, rec):
    _, kept = storage.add_highlight(rec, (0.0, 1), (2.0, 1))
    storage.set_highlight_comment(rec, kept, "Plan")
    storage.update_segment_text(rec, 0.0, 1.0, "So we meet on Tuesday at ten.")
    # "meet on" kept (now words 2-3), "Monday" changed, "at ten." kept, and on into the next paragraph.
    highlights = storage.highlights(rec)
    assert [_pieces(h) for h in highlights] == [[(0.0, 2, 3)], [(0.0, 5, 6), (2.0, 0, 1)]]
    assert [(h["id"] == kept, h["comment"]) for h in highlights] == [(True, "Plan"), (False, None)]


def test_editing_away_every_highlighted_word_deletes_the_highlight(storage, rec):
    _, kept = storage.add_highlight(rec, (0.0, 3), (0.0, 3))
    storage.set_highlight_comment(rec, kept, "Day")
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Friday at ten.")
    assert storage.highlights(rec) == []


def test_deleting_a_paragraph_takes_its_words_out_of_highlights(storage, rec):
    storage.add_highlight(rec, (0.0, 5), (4.0, 0))
    storage.delete_segment(rec, 2.0, 3.0)
    assert [_pieces(h) for h in storage.highlights(rec)] == [[(0.0, 5, 5), (4.0, 0, 0)]]
    storage.delete_segment(rec, 0.0, 1.0)
    storage.delete_segment(rec, 4.0, 5.0)
    assert storage.highlights(rec) == []


def test_a_change_of_speaker_leaves_highlights_alone(storage, rec):
    storage.add_highlight(rec, (0.0, 0), (4.0, 0))
    before = storage.highlights(rec)
    storage.set_segments_speaker(rec, [(0.0, 1.0), (2.0, 3.0)], BORIS)
    assert storage.highlights(rec) == before


def test_deleting_the_recording_deletes_its_highlights(db, storage, rec):
    storage.add_highlight(rec, (0.0, 0), (0.0, 0))
    storage.delete_many([rec])
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM highlights").fetchone()[0] == 0


def test_clearing_all_data_deletes_highlights(db, storage, rec):
    storage.add_highlight(rec, (0.0, 0), (0.0, 0))
    storage.clear()
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM highlights").fetchone()[0] == 0


def _new_version(tmp_path, segments):
    return Transcript(audio_path=str(tmp_path / "a.wav"), language="en", segments=segments)


def test_transcribed_again_the_recording_loses_its_highlights(storage, rec, tmp_path):
    storage.add_highlight(rec, (0.0, 0), (0.0, 1))
    storage.replace(rec, _new_version(tmp_path, [_seg(0.0, "We meet on Monday at ten.")]))
    assert storage.highlights(rec) == []


def test_with_speakers_identified_highlights_keep_their_words(storage, rec, tmp_path):
    _, kept = storage.add_highlight(rec, (0.0, 4), (2.0, 1))
    storage.set_highlight_comment(rec, kept, "Plan")
    # The same text, cut where the speaker changes.
    storage.replace(rec, _new_version(tmp_path, [
        _seg(0.0, "We meet on Monday"),
        _seg(1.0, "at ten. Bring the", BORIS),
        _seg(2.5, "budget for the spring."),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]), keep_highlights=True)
    [highlight] = storage.highlights(rec)
    assert highlight["id"] == kept and highlight["comment"] == "Plan"
    assert _pieces(highlight) == [(1.0, 0, 3)]


def test_with_speakers_identified_changed_words_lose_their_highlight(storage, rec, tmp_path):
    storage.add_highlight(rec, (0.0, 0), (0.0, 5))
    storage.replace(rec, _new_version(tmp_path, [_seg(0.0, "We meet on Monday at 10.")]), keep_highlights=True)
    assert [_pieces(h) for h in storage.highlights(rec)] == [[(0.0, 0, 4)]]


# ── API ──────────────────────────────────────────────────────────────────────

@pytest.fixture
def api(db, rec, tmp_path):
    queue = TranscriptionQueue(JobStore(db_path=db), Runner(), recordings_dir=tmp_path / "recordings")
    queue.pause()
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: SpeakerMemoryService(db_path=db)
    yield TestClient(app), queue
    app.dependency_overrides.clear()


def _at(start, word):
    return {"segment_start": start, "word": word}


def test_the_api_adds_comments_cuts_and_deletes_highlights(api, rec):
    client, _ = api
    assert client.get(f"/transcripts/{rec}/highlights").json() == []
    r = client.post(f"/transcripts/{rec}/highlights", json={"from": _at(0.0, 4), "to": _at(2.0, 1)})
    assert r.status_code == 200, r.text
    body = r.json()
    [highlight] = body["highlights"]
    assert body["id"] == highlight["id"] and highlight["comment"] is None
    assert _pieces(highlight) == [(0.0, 4, 5), (2.0, 0, 1)]

    r = client.patch(f"/transcripts/{rec}/highlights/{body['id']}", json={"comment": "Plan"})
    assert r.status_code == 204
    assert client.get(f"/transcripts/{rec}/highlights").json()[0]["comment"] == "Plan"

    r = client.post(f"/transcripts/{rec}/highlights/remove", json={"from": _at(0.0, 5), "to": _at(0.0, 5)})
    assert r.status_code == 200
    assert [(_pieces(h), h["comment"]) for h in r.json()] == [([(0.0, 4, 4)], "Plan"), ([(2.0, 0, 1)], None)]

    assert client.delete(f"/transcripts/{rec}/highlights/{body['id']}").status_code == 204
    assert len(client.get(f"/transcripts/{rec}/highlights").json()) == 1


def test_the_api_refuses_what_is_not_there(api, rec):
    client, _ = api
    assert client.get("/transcripts/999/highlights").status_code == 404
    assert client.post(f"/transcripts/{rec}/highlights", json={"from": _at(9.0, 0), "to": _at(9.0, 0)}).status_code == 404
    assert client.post(f"/transcripts/{rec}/highlights", json={"from": _at(0.0, 0), "to": _at(0.0, 60)}).status_code == 404
    assert client.patch(f"/transcripts/{rec}/highlights/77", json={"comment": "x"}).status_code == 404
    assert client.delete(f"/transcripts/{rec}/highlights/77").status_code == 404


def test_highlights_cannot_be_changed_while_the_recording_is_in_the_queue(api, rec):
    client, queue = api
    r = client.post(f"/transcripts/{rec}/highlights", json={"from": _at(0.0, 0), "to": _at(0.0, 0)})
    hid = r.json()["id"]
    queue.add(audio_path="/tmp/a.wav", title="Weekly", transcript_id=rec, kind="identify_speakers",
              whisper_model="", language="en", diarize=True)
    refused = [
        client.post(f"/transcripts/{rec}/highlights", json={"from": _at(0.0, 1), "to": _at(0.0, 2)}),
        client.post(f"/transcripts/{rec}/highlights/remove", json={"from": _at(0.0, 0), "to": _at(0.0, 0)}),
        client.patch(f"/transcripts/{rec}/highlights/{hid}", json={"comment": "x"}),
        client.delete(f"/transcripts/{rec}/highlights/{hid}"),
    ]
    assert [(r.status_code, r.json()["code"]) for r in refused] == [(409, "transcript_busy")] * len(refused)
    assert client.get(f"/transcripts/{rec}/highlights").status_code == 200
