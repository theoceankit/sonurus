"""The API's SpeakerMemoryService is one instance shared by request threads (sync
routes run in the thread pool) and the queue thread, which reloads it after
every saved transcript. A change that takes several steps must not be torn
apart by a reload or by another request.

Each test forces one interleaving: a hook in the middle of a change starts the
other thread and gives it a short while to run. Without a lock the other thread
runs through the gap and the change is lost; with one it waits, the hook stops
waiting and the change completes first. The result never depends on timing.
"""
import threading

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_memory_service, get_storage_service
from app.api.main import app
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services.commit_service import CommitService
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService

# How long a hook lets the other thread run. Only a lock-free run finishes in
# it; a fixed run waits it out once per test.
GAP = 0.3


class Interleave:
    """Runs other() in a thread at a point inside a change, once."""

    def __init__(self):
        self.threads = []

    def run(self, other, wait_for=None):
        done = threading.Event()

        def target():
            try:
                other()
            finally:
                done.set()

        thread = threading.Thread(target=target, daemon=True)
        self.threads.append(thread)
        thread.start()
        (wait_for or done).wait(GAP)

    def join(self):
        for thread in self.threads:
            thread.join(10)
            assert not thread.is_alive()


def _after(obj, name, hook):
    """Calls hook(*args) after obj.name(*args) on this instance only."""
    original = getattr(obj, name)

    def wrapped(*args, **kwargs):
        result = original(*args, **kwargs)
        hook(*args, **kwargs)
        return result

    setattr(obj, name, wrapped)


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "sonorus.db")


@pytest.fixture
def memory(db, tmp_path):
    return SpeakerMemoryService(db_path=db, photos_dir=tmp_path / "speaker_photos")


@pytest.fixture
def client(db, memory):
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: memory
    yield TestClient(app)
    app.dependency_overrides.pop(get_storage_service, None)
    app.dependency_overrides.pop(get_memory_service, None)


def _stored_name(db, spk_id):
    return SpeakerMemoryService(db_path=db).get_name(spk_id)


def test_a_rename_survives_a_reload_from_the_queue(client, memory, db):
    """The queue reloads memory between set_name() and save_names_only() of PATCH
    /speakers: the new name must still be saved and shown."""
    spk = client.post("/speakers", json={"name": "Anna"}).json()["id"]
    gap = Interleave()
    _after(memory, "set_name", lambda *_: gap.run(memory.reload))

    r = client.patch(f"/speakers/{spk}", json={"name": "Anna Smith"})
    gap.join()

    assert r.status_code == 200
    assert r.json()["name"] == "Anna Smith"
    assert _stored_name(db, spk) == "Anna Smith"
    assert memory.get_name(spk) == "Anna Smith"


def test_two_renames_at_once_are_both_saved(client, memory, db):
    """A second rename names its speaker while the first is saving: neither
    name may be dropped."""
    first = client.post("/speakers", json={"name": "Anna"}).json()["id"]
    second = client.post("/speakers", json={"name": "Boris"}).json()["id"]
    second_named = threading.Event()
    first_saved = threading.Event()
    gap = Interleave()

    def after_set_name(spk_id, *_):
        if spk_id == second:
            second_named.set()
            first_saved.wait(10)  # the second request saves only after the first has

    def after_write(_names, name_ids):
        if first in name_ids and not gap.threads:
            gap.run(lambda: client.patch(f"/speakers/{second}", json={"name": "Boris Ivanov"}),
                    wait_for=second_named)

    _after(memory, "set_name", after_set_name)
    _after(memory._repo, "save_names_only", after_write)
    _after(memory, "save_names_only", lambda: first_saved.set())

    r = client.patch(f"/speakers/{first}", json={"name": "Anna Smith"})
    gap.join()

    assert r.status_code == 200
    assert _stored_name(db, first) == "Anna Smith"
    assert _stored_name(db, second) == "Boris Ivanov"


def test_a_profile_recomputed_by_a_request_survives_a_reload(memory, db):
    """The queue reloads memory between update_embedding() and save() of a
    commit run by a request: the recomputed profile must still be saved."""
    storage = TranscriptStorageService(db_path=db)
    spk = memory.create_named_speaker("Anna")
    emb = np.random.default_rng(0).standard_normal(256).astype(np.float32)
    storage.save(Transcript(audio_path="files/a.wav", language="en", segments=[
        Segment(0.0, 2.0, "Hi", "SPEAKER_00", speaker_resolved=spk, embedding=emb),
    ]))
    gap = Interleave()
    _after(memory, "update_embedding", lambda *_: gap.run(memory.reload))

    CommitService(memory, storage).commit_speaker(spk)
    gap.join()

    stored = SpeakerMemoryService(db_path=db).known_speakers
    assert spk in stored
    np.testing.assert_allclose(stored[spk], emb / np.linalg.norm(emb), rtol=1e-5)
    assert spk in memory.known_speakers
