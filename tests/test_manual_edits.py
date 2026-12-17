"""What the user corrected by hand, apart from what a job made: the speaker
set on a segment (speaker_edited) and the text a job wrote before the user
changed it (text_auto). Kept through the user's other changes and through
speakers identified on the same text, gone with a recording transcribed again."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_memory_service, get_storage_service, get_transcription_queue
from app.api.main import app
from app.models.segment import UNASSIGNED, Segment
from app.models.transcript import Transcript
from app.services.commit_service import CommitService
from app.services.job_store import JobStore
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_queue import TranscriptionQueue
from queue_helpers import Runner

ANNA, BORIS = "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"


def _seg(start, text, speaker=ANNA, end=None):
    return Segment(start, end if end is not None else start + 1.0, text, "SPEAKER_00", speaker_resolved=speaker)


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "sonorus.db")


@pytest.fixture
def storage(db):
    return TranscriptStorageService(db_path=db)


@pytest.fixture
def rec(storage, tmp_path):
    return storage.save(Transcript(audio_path=str(tmp_path / "a.wav"), language="en", title="Weekly", segments=[
        _seg(0.0, "We meet on Monday at ten."),
        _seg(2.0, "Bring the budget for the spring."),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]))


def _new_version(tmp_path, segments):
    return Transcript(audio_path=str(tmp_path / "a.wav"), language="en", segments=segments)


def _marks(storage, rec):
    return [(s.start, s.speaker_edited, s.text_auto) for s in storage.load(rec, with_embeddings=False).segments]


# ── Storage ──────────────────────────────────────────────────────────────────

def test_a_new_database_has_the_columns_of_edits(db, storage):
    with sqlite3.connect(db) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(segments)")}
    assert {"speaker_edited", "text_auto"} <= columns


def test_a_saved_transcript_has_no_edits(storage, rec):
    assert _marks(storage, rec) == [(0.0, False, None), (2.0, False, None), (4.0, False, None)]


def test_a_speaker_set_by_the_user_is_marked(storage, rec):
    storage.set_segments_speaker(rec, [(2.0, 3.0)], BORIS)
    assert _marks(storage, rec) == [(0.0, False, None), (2.0, True, None), (4.0, False, None)]


def test_unassigned_by_the_user_is_marked_too(storage, rec):
    storage.set_segments_speaker(rec, [(0.0, 1.0)], UNASSIGNED)
    [first, *_] = storage.load(rec, with_embeddings=False).segments
    assert first.unassigned and first.speaker_edited


def test_an_edited_text_keeps_what_the_job_wrote(storage, rec):
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Tuesday at ten.")
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Tuesday at eleven.")
    [first, *_] = storage.load(rec, with_embeddings=False).segments
    assert first.text == "We meet on Tuesday at eleven."
    assert first.text_auto == "We meet on Monday at ten."
    assert first.text_edited and not first.speaker_edited


def test_a_text_edited_back_to_what_the_job_wrote_is_not_edited(storage, rec):
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Tuesday at ten.")
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Monday at ten.")
    [first, *_] = storage.load(rec, with_embeddings=False).segments
    assert first.text_auto is None and not first.text_edited


def test_the_same_text_saved_again_is_no_edit(storage, rec):
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Monday at ten.")
    assert _marks(storage, rec)[0] == (0.0, False, None)


def test_merged_and_deleted_speakers_leave_the_marks(storage, rec):
    storage.set_segments_speaker(rec, [(0.0, 1.0)], BORIS)
    storage.move_speaker(BORIS, ANNA)
    assert _marks(storage, rec)[0] == (0.0, True, None)
    storage.unassign_speaker(ANNA)
    assert [(s.unassigned, s.speaker_edited) for s in storage.load(rec, with_embeddings=False).segments] == [
        (True, True), (True, False), (True, False)]


def test_an_assignment_can_be_set_unedited(storage, rec):
    storage.set_segments_speaker(rec, [(0.0, 1.0), (2.0, 3.0)], BORIS)
    storage.set_segments_speaker(rec, [(0.0, 1.0), (2.0, 3.0)], ANNA, edited={2.0})
    assert _marks(storage, rec)[:2] == [(0.0, False, None), (2.0, True, None)]


def test_undo_gives_the_segments_the_marks_they_had(db, storage, rec):
    storage.set_segments_speaker(rec, [(2.0, 3.0)], BORIS)  # set by hand before
    storage.set_segments_speaker(rec, [(0.0, 1.0), (2.0, 3.0)], BORIS)
    CommitService(SpeakerMemoryService(db_path=db), storage).undo_assignment(
        rec, [(0.0, 1.0), (2.0, 3.0)], ANNA, {BORIS}, edited={2.0})
    assert _marks(storage, rec)[:2] == [(0.0, False, None), (2.0, True, None)]


def test_transcribed_again_the_recording_loses_its_edits(storage, rec, tmp_path):
    storage.set_segments_speaker(rec, [(2.0, 3.0)], BORIS)
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Tuesday at ten.")
    storage.replace(rec, _new_version(tmp_path, [_seg(0.0, "We meet on Monday at ten."), _seg(2.0, "Bring it.")]))
    assert _marks(storage, rec) == [(0.0, False, None), (2.0, False, None)]


def test_with_speakers_identified_a_whole_edited_segment_keeps_its_text_of_the_job(storage, rec, tmp_path):
    storage.update_segment_text(rec, 2.0, 3.0, "Bring the budget for the summer.")
    storage.replace(rec, _new_version(tmp_path, [
        _seg(0.0, "We meet on Monday at ten."),
        _seg(2.0, "Bring the budget for the summer.", BORIS),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]), same_text=True)
    assert _marks(storage, rec) == [(0.0, False, None), (2.0, False, "Bring the budget for the spring."),
                                    (4.0, False, None)]


def test_with_speakers_identified_a_cut_edited_segment_cuts_its_text_of_the_job(storage, rec, tmp_path):
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Tuesday, at ten sharp.")
    storage.replace(rec, _new_version(tmp_path, [
        _seg(0.0, "We meet on Tuesday,", end=0.4),
        _seg(0.4, "at ten sharp.", BORIS, end=1.0),
        _seg(2.0, "Bring the budget for the spring."),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]), same_text=True)
    assert _marks(storage, rec) == [(0.0, False, "We meet on Monday"), (0.4, False, "at ten."),
                                    (2.0, False, None), (4.0, False, None)]


def test_with_speakers_identified_a_piece_left_as_the_job_wrote_it_is_not_edited(storage, rec, tmp_path):
    storage.update_segment_text(rec, 0.0, 1.0, "We meet on Monday at noon.")
    storage.replace(rec, _new_version(tmp_path, [
        _seg(0.0, "We meet on Monday", end=0.4),
        _seg(0.4, "at noon.", BORIS, end=1.0),
        _seg(2.0, "Bring the budget for the spring."),
        _seg(4.0, "I will send the numbers.", BORIS),
    ]), same_text=True)
    assert _marks(storage, rec)[:2] == [(0.0, False, None), (0.4, False, "at ten.")]


def test_the_list_counts_the_edited_segments(storage, rec):
    storage.set_segments_speaker(rec, [(2.0, 3.0)], BORIS)
    storage.update_segment_text(rec, 2.0, 3.0, "Bring the budget.")
    storage.update_segment_text(rec, 4.0, 5.0, "I will send the totals.")
    [row] = storage.list_all()
    assert row["edited_segments"] == 2


# ── API ──────────────────────────────────────────────────────────────────────

@pytest.fixture
def api(db, rec, tmp_path):
    queue = TranscriptionQueue(JobStore(db_path=db), Runner(), recordings_dir=tmp_path / "recordings")
    queue.pause()
    memory = SpeakerMemoryService(db_path=db)
    for speaker_id, name in ((ANNA, "Anna"), (BORIS, "Boris")):
        memory.set_name(speaker_id, name)
    memory.save_names_only()
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: SpeakerMemoryService(db_path=db)
    yield TestClient(app)
    app.dependency_overrides.clear()


def _flags(client, rec):
    return [(s["start"], s["speaker_edited"], s["text_edited"]) for s in client.get(f"/transcripts/{rec}").json()["segments"]]


def test_segments_say_what_the_user_edited(api, rec):
    api.patch(f"/transcripts/{rec}/segments/0.0/text", json={"text": "We meet on Tuesday."})
    api.post(f"/transcripts/{rec}/speaker-assignments", json={"segment_starts": [2.0], "speaker_id": BORIS})
    assert _flags(api, rec) == [(0.0, False, True), (2.0, True, False), (4.0, False, False)]


def test_an_assignment_answers_which_segments_had_their_speaker_set_already(api, rec):
    api.post(f"/transcripts/{rec}/speaker-assignments", json={"segment_starts": [2.0], "speaker_id": BORIS})
    r = api.post(f"/transcripts/{rec}/speaker-assignments", json={"segment_starts": [0.0, 2.0], "speaker_id": BORIS})
    assert r.json()["edited_segment_starts"] == [2.0]


def test_undo_takes_back_the_marks_of_the_assignment(api, rec):
    api.post(f"/transcripts/{rec}/speaker-assignments", json={"segment_starts": [2.0], "speaker_id": BORIS})
    edited = api.post(f"/transcripts/{rec}/speaker-assignments",
                      json={"segment_starts": [0.0, 2.0], "speaker_id": BORIS}).json()["edited_segment_starts"]
    r = api.post(f"/transcripts/{rec}/speaker-assignments/undo", json={
        "segment_starts": [0.0, 2.0], "speaker_id": ANNA, "edited_segment_starts": edited})
    assert r.status_code == 204
    assert _flags(api, rec) == [(0.0, False, False), (2.0, True, False), (4.0, False, False)]


def test_the_list_of_recordings_counts_their_edited_segments(api, rec):
    api.patch(f"/transcripts/{rec}/segments/4.0/text", json={"text": "I will send the totals."})
    [row] = api.get("/transcripts").json()
    assert row["edited_segments"] == 1
