"""Email addresses of speakers: who may have one, uniqueness, what deleting,
merging and the data reset do with them, and the API that edits them and
attaches one when a speaker is assigned from a meeting's invitee."""
import uuid as uuid_module

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import (
    get_live_recording_service, get_memory_service, get_storage_service, get_transcription_queue,
)
from app.api.main import app
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services.commit_service import CommitService
from app.services.speaker_memory_service import (
    EmailNeedsName, EmailTaken, InvalidEmail, SpeakerMemoryService,
)
from app.services.transcript_storage_service import TranscriptStorageService

X = np.array([1.0, 0.0, 0.0], dtype=np.float32)


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "sonorus.db")


@pytest.fixture
def memory(db):
    return SpeakerMemoryService(db_path=db)


@pytest.fixture
def storage(db):
    return TranscriptStorageService(db_path=db)


def _voice(memory, emb=X):
    spk = str(uuid_module.uuid4())
    memory.update_embedding(spk, emb)
    memory.save()
    return spk


def _recording(storage, speakers):
    return storage.save(Transcript(audio_path="files/test.wav", language="en", segments=[
        Segment(float(i), i + 1.0, f"Text {i}", "SPEAKER_00", speaker_resolved=spk, embedding=X)
        for i, spk in enumerate(speakers)
    ]))


# ── memory ────────────────────────────────────────────────────────────────────

def test_a_named_speaker_has_no_email_at_first(memory):
    assert memory.get_emails(memory.create_named_speaker("Anna")) == []


def test_emails_are_kept_trimmed_lowercase_and_sorted(db, memory):
    spk = memory.create_named_speaker("Anna")
    memory.set_emails(spk, [" Anna@Work.example ", "anna@home.example"])
    assert memory.get_emails(spk) == ["anna@home.example", "anna@work.example"]
    # Another instance (the pipeline's, a restart) reads the same.
    assert SpeakerMemoryService(db_path=db).get_emails(spk) == ["anna@home.example", "anna@work.example"]


def test_the_same_email_twice_in_one_list_is_kept_once(memory):
    spk = memory.create_named_speaker("Anna")
    memory.set_emails(spk, ["anna@example.com", "ANNA@example.com"])
    assert memory.get_emails(spk) == ["anna@example.com"]


def test_set_emails_replaces_the_list(memory):
    spk = memory.create_named_speaker("Anna")
    memory.set_emails(spk, ["a@example.com", "b@example.com"])
    memory.set_emails(spk, ["b@example.com"])
    assert memory.get_emails(spk) == ["b@example.com"]
    memory.set_emails(spk, [])
    assert memory.get_emails(spk) == []


@pytest.mark.parametrize("email", ["", "anna", "anna@", "@example.com", "an na@example.com", "a@b@c", "a" * 250 + "@x.io"])
def test_an_invalid_email_is_refused_and_nothing_changes(memory, email):
    spk = memory.create_named_speaker("Anna")
    memory.set_emails(spk, ["anna@example.com"])
    with pytest.raises(InvalidEmail):
        memory.set_emails(spk, ["new@example.com", email])
    assert memory.get_emails(spk) == ["anna@example.com"]


def test_an_email_of_another_speaker_is_refused_whatever_its_case(memory):
    anna = memory.create_named_speaker("Anna")
    other = memory.create_named_speaker("Anna")
    memory.set_emails(anna, ["anna@example.com"])
    with pytest.raises(EmailTaken) as refused:
        memory.set_emails(other, ["x@example.com", "ANNA@example.com"])
    assert refused.value.owner_id == anna
    assert memory.get_emails(other) == []


def test_a_speaker_without_a_name_has_no_email(memory):
    voice = _voice(memory)
    with pytest.raises(EmailNeedsName):
        memory.set_emails(voice, ["a@example.com"])
    with pytest.raises(EmailNeedsName):
        memory.add_email(voice, "a@example.com")
    assert memory.get_emails(voice) == []


def test_add_email_says_whether_it_added_one(memory):
    spk = memory.create_named_speaker("Anna")
    assert memory.add_email(spk, "Anna@Example.com") is True
    assert memory.add_email(spk, "anna@example.com") is False
    assert memory.get_emails(spk) == ["anna@example.com"]


def test_add_email_of_another_speaker_is_refused(memory):
    anna = memory.create_named_speaker("Anna")
    memory.add_email(anna, "anna@example.com")
    other = memory.create_named_speaker("Bob")
    with pytest.raises(EmailTaken):
        memory.add_email(other, "anna@example.com")
    assert memory.get_emails(other) == []


def test_remove_email(memory):
    spk = memory.create_named_speaker("Anna")
    memory.set_emails(spk, ["a@example.com", "b@example.com"])
    memory.remove_email(spk, "A@example.com")
    assert memory.get_emails(spk) == ["b@example.com"]


def test_speaker_by_email(memory):
    spk = memory.create_named_speaker("Anna")
    memory.add_email(spk, "anna@example.com")
    assert memory.speaker_by_email(" ANNA@example.com ") == spk
    assert memory.speaker_by_email("nobody@example.com") is None


def test_emails_by_speaker(memory):
    anna = memory.create_named_speaker("Anna")
    bob = memory.create_named_speaker("Bob")
    memory.set_emails(anna, ["b@example.com", "a@example.com"])
    memory.add_email(bob, "bob@example.com")
    assert memory.emails_by_speaker() == {anna: ["a@example.com", "b@example.com"], bob: ["bob@example.com"]}


def test_removing_a_speaker_frees_their_emails(memory):
    spk = memory.create_named_speaker("Anna")
    memory.add_email(spk, "anna@example.com")
    memory.remove_speaker(spk)
    assert memory.speaker_by_email("anna@example.com") is None
    other = memory.create_named_speaker("Anna")
    assert memory.add_email(other, "anna@example.com") is True


def test_clear_removes_every_email(memory):
    spk = memory.create_named_speaker("Anna")
    memory.add_email(spk, "anna@example.com")
    memory.clear()
    assert memory.emails_by_speaker() == {}


def test_emails_change_no_voice(memory):
    spk = _voice(memory)
    memory.set_name(spk, "Anna")
    memory.save_names_only()
    before = memory.known_speakers[spk].copy()
    memory.set_emails(spk, ["anna@example.com"])
    assert np.array_equal(memory.known_speakers[spk], before)
    assert memory.resolve({"SPEAKER_00": X}) == {"SPEAKER_00": spk}


# ── merge ─────────────────────────────────────────────────────────────────────

def test_merge_gives_the_emails_to_the_speaker_kept(memory, storage):
    anna = _voice(memory)
    memory.set_name(anna, "Anna")
    memory.save_names_only()
    twin = memory.create_named_speaker("Anna K")
    memory.set_emails(anna, ["anna@work.example"])
    memory.set_emails(twin, ["anna@home.example"])
    _recording(storage, [anna, twin])
    CommitService(memory, storage).merge_speaker(twin, anna)
    assert memory.get_emails(anna) == ["anna@home.example", "anna@work.example"]
    assert memory.speaker_by_email("anna@home.example") == anna


def test_merge_into_an_unnamed_speaker_gives_them_the_emails(memory, storage):
    voice = _voice(memory)
    anna = memory.create_named_speaker("Anna")
    memory.add_email(anna, "anna@example.com")
    _recording(storage, [voice, anna])
    CommitService(memory, storage).merge_speaker(anna, voice)
    assert memory.get_emails(voice) == ["anna@example.com"]


# ── API ───────────────────────────────────────────────────────────────────────

class _Idle:
    def is_recording(self) -> bool:
        return False

    def is_running(self) -> bool:
        return False

    def is_busy(self, *_args) -> bool:
        return False


@pytest.fixture
def client(db, memory):
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: memory
    yield TestClient(app)
    app.dependency_overrides.clear()


def _row(client, spk):
    return next(row for row in client.get("/speakers").json() if row["id"] == spk)


def test_the_speakers_list_has_emails(client, memory):
    anna = memory.create_named_speaker("Anna")
    memory.set_emails(anna, ["b@example.com", "a@example.com"])
    voice = _voice(memory)
    assert _row(client, anna)["emails"] == ["a@example.com", "b@example.com"]
    assert _row(client, voice)["emails"] == []


def test_patch_sets_the_emails(client, memory):
    anna = memory.create_named_speaker("Anna")
    r = client.patch(f"/speakers/{anna}", json={"emails": ["Anna@Example.com", "anna@home.example"]})
    assert r.status_code == 200, r.text
    assert r.json()["emails"] == ["anna@example.com", "anna@home.example"]
    r = client.patch(f"/speakers/{anna}", json={"emails": []})
    assert r.json()["emails"] == []


def test_patch_with_a_taken_email_changes_nothing(client, memory):
    anna = memory.create_named_speaker("Anna")
    memory.add_email(anna, "anna@example.com")
    bob = memory.create_named_speaker("Bob")
    r = client.patch(f"/speakers/{bob}", json={"name": "Bobby", "emails": ["anna@example.com"]})
    assert r.status_code == 409
    assert r.json()["code"] == "email_taken"
    assert "Anna" in r.json()["detail"]
    assert _row(client, bob)["name"] == "Bob"
    assert _row(client, bob)["emails"] == []


def test_patch_with_an_invalid_email_changes_nothing(client, memory):
    anna = memory.create_named_speaker("Anna")
    r = client.patch(f"/speakers/{anna}", json={"name": "Anne", "emails": ["anna"]})
    assert r.status_code == 400
    assert r.json()["code"] == "email_invalid"
    assert _row(client, anna)["name"] == "Anna"


def test_patch_emails_of_an_unnamed_speaker_is_refused(client, memory):
    voice = _voice(memory)
    r = client.patch(f"/speakers/{voice}", json={"emails": ["a@example.com"]})
    assert r.status_code == 400
    assert r.json()["code"] == "email_needs_name"


def test_patch_naming_a_speaker_and_giving_an_email_at_once(client, memory, storage):
    voice = _voice(memory)
    _recording(storage, [voice])
    r = client.patch(f"/speakers/{voice}", json={"name": "Anna", "emails": ["anna@example.com"]})
    assert r.status_code == 200, r.text
    assert r.json()["emails"] == ["anna@example.com"]


def test_assign_to_a_new_speaker_with_an_email(client, memory, storage):
    voice = _voice(memory)
    db_id = _recording(storage, [voice])
    r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={
        "segment_starts": [0.0], "speaker_name": "Dana Scully", "speaker_email": "Dana@FBI.example",
    })
    assert r.status_code == 200, r.text
    assert r.json()["email_added"] is True
    assert _row(client, r.json()["speaker_id"])["emails"] == ["dana@fbi.example"]


def test_assign_to_a_speaker_adds_the_email(client, memory, storage):
    voice = _voice(memory)
    dana = memory.create_named_speaker("Dana")
    db_id = _recording(storage, [voice])
    r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={
        "segment_starts": [0.0], "speaker_id": dana, "speaker_email": "dana@fbi.example",
    })
    assert r.status_code == 200, r.text
    assert r.json() == {"speaker_id": dana, "email_added": True, "edited_segment_starts": []}
    assert memory.get_emails(dana) == ["dana@fbi.example"]


def test_assign_with_an_email_the_speaker_has_adds_nothing(client, memory, storage):
    voice = _voice(memory)
    dana = memory.create_named_speaker("Dana")
    memory.add_email(dana, "dana@fbi.example")
    db_id = _recording(storage, [voice])
    r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={
        "segment_starts": [0.0], "speaker_id": dana, "speaker_email": "DANA@fbi.example",
    })
    assert r.json()["email_added"] is False


def test_assign_without_an_email_adds_none(client, memory, storage):
    voice = _voice(memory)
    dana = memory.create_named_speaker("Dana")
    db_id = _recording(storage, [voice])
    r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={"segment_starts": [0.0], "speaker_id": dana})
    assert r.json() == {"speaker_id": dana, "email_added": False, "edited_segment_starts": []}


def test_assign_with_an_email_of_another_speaker_changes_nothing(client, memory, storage):
    voice = _voice(memory)
    fox = memory.create_named_speaker("Fox")
    memory.add_email(fox, "dana@fbi.example")
    dana = memory.create_named_speaker("Dana")
    db_id = _recording(storage, [voice])
    before = {row["id"] for row in client.get("/speakers").json()}
    for body in ({"speaker_id": dana}, {"speaker_name": "Dana Scully"}):
        r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={
            "segment_starts": [0.0], "speaker_email": "dana@fbi.example", **body,
        })
        assert r.status_code == 409
        assert r.json()["code"] == "email_taken"
    assert {row["id"] for row in client.get("/speakers").json()} == before
    assert client.get(f"/transcripts/{db_id}").json()["segments"][0]["speaker_resolved"] == voice
    assert memory.get_emails(dana) == []


def test_assign_with_an_invalid_email_changes_nothing(client, memory, storage):
    voice = _voice(memory)
    db_id = _recording(storage, [voice])
    r = client.post(f"/transcripts/{db_id}/speaker-assignments", json={
        "segment_starts": [0.0], "speaker_name": "Dana", "speaker_email": "dana",
    })
    assert r.status_code == 400
    assert r.json()["code"] == "email_invalid"
    assert [row["id"] for row in client.get("/speakers").json()] == [voice]


def test_undo_takes_back_the_email_added(client, memory, storage):
    voice = _voice(memory)
    dana = memory.create_named_speaker("Dana")
    memory.add_email(dana, "dana@home.example")
    db_id = _recording(storage, [voice])
    client.post(f"/transcripts/{db_id}/speaker-assignments", json={
        "segment_starts": [0.0], "speaker_id": dana, "speaker_email": "dana@fbi.example",
    })
    r = client.post(f"/transcripts/{db_id}/speaker-assignments/undo", json={
        "segment_starts": [0.0], "speaker_id": voice, "added_email": "dana@fbi.example",
    })
    assert r.status_code == 204, r.text
    assert memory.get_emails(dana) == ["dana@home.example"]
    assert client.get(f"/transcripts/{db_id}").json()["segments"][0]["speaker_resolved"] == voice


def test_undo_takes_back_only_an_email_of_the_speaker_who_got_the_segments(client, memory, storage):
    voice = _voice(memory)
    dana = memory.create_named_speaker("Dana")
    fox = memory.create_named_speaker("Fox")
    memory.add_email(fox, "fox@fbi.example")
    db_id = _recording(storage, [voice])
    client.post(f"/transcripts/{db_id}/speaker-assignments", json={"segment_starts": [0.0], "speaker_id": dana})
    client.post(f"/transcripts/{db_id}/speaker-assignments/undo", json={
        "segment_starts": [0.0], "speaker_id": voice, "added_email": "fox@fbi.example",
    })
    assert memory.get_emails(fox) == ["fox@fbi.example"]


def test_reset_removes_the_emails(client, memory, db, tmp_path, monkeypatch):
    import app.config as config
    monkeypatch.setattr(config, "RECORDINGS_DIR", tmp_path / "recordings")
    monkeypatch.setattr(config, "SPEAKER_PHOTOS_DIR", tmp_path / "photos")
    app.dependency_overrides[get_live_recording_service] = lambda: _Idle()
    anna = memory.create_named_speaker("Anna")
    memory.add_email(anna, "anna@example.com")
    assert client.post("/data/reset").status_code == 200
    assert SpeakerMemoryService(db_path=db).emails_by_speaker() == {}
