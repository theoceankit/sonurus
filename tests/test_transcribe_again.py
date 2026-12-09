"""Transcribe a finished recording again: a job over it replaces its segments,
keeping its title, note and id, and speaker memory is recomputed from the
database (CommitService only)."""
import sqlite3
import threading
from unittest.mock import MagicMock, patch

import numpy as np
import pytest
from fastapi.testclient import TestClient

import app.config as config
from app.api.dependencies import get_memory_service, get_storage_service, get_transcription_queue
from app.api.main import app
from app.db.migrations import LATEST
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services.commit_service import CommitService
from app.services.job_store import JobStore
from app.services.model_service import ALIGNMENT_CATALOG, WHISPER_CATALOG
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_job import make_job_runner
from app.services.transcription_queue import TranscriptBusy, TranscriptionQueue
from db_releases import user_version
from queue_helpers import Runner

ANNA, BORIS, CARL, UNNAMED = (f"00000000-0000-4000-8000-00000000000{i}" for i in range(1, 5))
E_ANNA, E_BORIS, E_CARL, E_UNNAMED = (np.eye(4)[i] for i in range(4))


def _seg(start, speaker, embedding, text="Hello there."):
    return Segment(start, start + 1.0, text, "SPEAKER_00", speaker_resolved=speaker, embedding=embedding)


WEEKLY_STARTED, WEEKLY_ENDED = "2026-12-01T10:00:00+01:00", "2026-12-01T10:45:00+01:00"


@pytest.fixture
def db(tmp_path):
    return str(tmp_path / "sonorus.db")


@pytest.fixture
def world(db, tmp_path):
    """Two recordings: "Weekly" (Anna, Boris, an unnamed speaker), the one to
    transcribe again, with a title and a note; "Other" (Boris, Carl)."""
    storage = TranscriptStorageService(db_path=db)
    memory = SpeakerMemoryService(db_path=db)
    for spk, vec in ((ANNA, E_ANNA), (BORIS, E_BORIS), (CARL, E_CARL), (UNNAMED, E_UNNAMED)):
        memory.update_embedding(spk, vec, 1)
    for spk, name in ((ANNA, "Anna"), (BORIS, "Boris"), (CARL, "Carl")):
        memory.set_name(spk, name)
    memory.save()
    audio = tmp_path / "weekly.wav"
    audio.write_bytes(b"RIFF")
    weekly = storage.save(Transcript(
        audio_path=str(audio), language="en", title="Weekly",
        segments=[_seg(0.0, ANNA, E_ANNA), _seg(2.0, BORIS, E_BORIS), _seg(4.0, UNNAMED, E_UNNAMED)]),
        started_at=WEEKLY_STARTED, ended_at=WEEKLY_ENDED)
    other = storage.save(Transcript(
        audio_path=str(tmp_path / "other.wav"), language="en", title="Other",
        segments=[_seg(0.0, BORIS, 0.9 * E_BORIS + 0.1 * E_CARL), _seg(2.0, CARL, E_CARL)]))
    storage.save_note(weekly, {"type": "doc", "content": [{"type": "paragraph"}]})
    storage.mark_opened(weekly)
    commit = CommitService(memory, storage)
    for spk in (ANNA, BORIS, CARL, UNNAMED):
        commit.commit_speaker(spk)
    return storage, memory, weekly, other, str(audio)


def _analysis(language="de"):
    """The new version: one sentence, Anna's voice."""
    return {"result": {"language": language, "segments": [
                {"start": 0.5, "end": 1.5, "text": "Hallo zusammen.", "speaker": "SPEAKER_00"}]},
            "voices": {"SPEAKER_00": E_ANNA},
            "turns": [{"start": 0.0, "end": 2.0, "speaker": "SPEAKER_00", "embedding": E_ANNA}],
            "diarized": True}


def _run(storage, db, job, analysis):
    with patch("app.services.transcription_job.require_job_models"), \
         patch("app.services.transcription_job.probe_audio"), \
         patch("app.services.transcription_job.pipeline_process.RUN_PIPELINE_IN_SUBPROCESS", True), \
         patch("app.services.transcription_job.run_pipeline_process", return_value=analysis) as pipeline, \
         patch("app.services.transcription_job.ensure_levels"):
        result = make_job_runner(storage, db, lambda: None)(job, lambda step: None, threading.Event())
    return result, pipeline


def _profiles(db):
    with sqlite3.connect(db) as conn:
        return {spk: np.frombuffer(blob, dtype=np.float32) if blob else None
                for spk, blob in conn.execute("SELECT id, embedding FROM speaker_embeddings")}


# ── Schema ───────────────────────────────────────────────────────────────────

def test_jobs_queued_before_the_kinds_transcribe_a_new_recording(tmp_path):
    db = str(tmp_path / "jobs.db")
    JobStore(db)
    with sqlite3.connect(db) as conn:
        conn.execute("ALTER TABLE transcription_jobs DROP COLUMN kind")
        conn.execute("ALTER TABLE transcription_jobs DROP COLUMN transcript_id")
        conn.execute("INSERT INTO transcription_jobs (id, position, audio_path, title, whisper_model, created_at) "
                     "VALUES ('old', 0, '/a.wav', 'a', 'small', '2026-01-01')")
        conn.execute("PRAGMA user_version = 1")
    job = JobStore(db).get("old")
    assert job["kind"] == "transcribe" and job["transcript_id"] is None
    assert user_version(db) == LATEST


def test_a_job_over_a_recording_names_it_and_a_new_one_does_not(tmp_path):
    store = JobStore(str(tmp_path / "jobs.db"))
    job = store.add("/a.wav", "a", "small", "en", kind="transcribe_again", transcript_id=7)
    assert (job["kind"], job["transcript_id"]) == ("transcribe_again", 7)
    assert store.job_for_transcript(7) == job and store.job_for_transcript(8) is None
    with pytest.raises(ValueError):
        store.add("/a.wav", "a", "small", "en", kind="transcribe_again")
    with pytest.raises(ValueError):
        store.add("/a.wav", "a", "small", "en", transcript_id=7)
    with pytest.raises(ValueError):
        store.add("/a.wav", "a", "small", "en", kind="other", transcript_id=7)


# ── Replacing a transcript ───────────────────────────────────────────────────

def test_replace_keeps_the_recording_and_swaps_its_segments(world, db):
    storage, _, weekly, _, audio = world
    store = JobStore(db)
    job = store.add(audio, "Weekly", "small", "de", kind="transcribe_again", transcript_id=weekly)
    before = storage.recording_meta(weekly)
    new = Transcript(audio_path=audio, language="de", title="ignored", diarized=False,
                     segments=[Segment(0.5, 1.5, "Hallo zusammen.", "SPEAKER_00", unassigned=True)],
                     match_scores={})
    assert storage.replace(weekly, new, job_id=job["id"]) is True
    loaded = storage.load(weekly)
    assert new.db_id == weekly
    assert [s.text for s in loaded.segments] == ["Hallo zusammen."]
    assert loaded.title == "Weekly" and loaded.language == "de" and loaded.diarized is False
    assert storage.get_note(weekly) is not None
    after = storage.recording_meta(weekly)
    assert (after["created_at"], after["title"]) == (before["created_at"], before["title"])
    # When the recording was made stays too.
    assert (after["started_at"], after["ended_at"]) == (WEEKLY_STARTED, WEEKLY_ENDED)
    assert store.get(job["id"]) is None
    assert storage.speaker_matches(weekly) == {}
    with sqlite3.connect(db) as conn:
        opened = conn.execute("SELECT opened FROM transcriptions WHERE id = ?", (weekly,)).fetchone()[0]
        indexed = [r[0] for r in conn.execute("SELECT text FROM search_segments")]
    assert opened == 1
    assert "Hallo zusammen." in indexed and indexed.count("Hello there.") == 2  # only "Other" left


def test_replace_of_a_deleted_recording_writes_nothing_but_drops_the_job(world, db):
    storage, _, weekly, _, audio = world
    store = JobStore(db)
    job = store.add(audio, "Weekly", "small", "de", kind="transcribe_again", transcript_id=weekly)
    storage.delete(weekly)
    assert storage.replace(weekly, Transcript(audio_path=audio, segments=[Segment(0, 1, "x", "SPEAKER_00")]),
                           job_id=job["id"]) is False
    assert store.get(job["id"]) is None
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM segments WHERE transcription_id = ?", (weekly,)).fetchone()[0] == 0


# ── The job ──────────────────────────────────────────────────────────────────

def test_the_job_replaces_the_transcript_and_recomputes_speakers(world, db):
    storage, _, weekly, other, audio = world
    carl_before = _profiles(db)[CARL]
    job = JobStore(db).add(audio, "Weekly", "small", "de", kind="transcribe_again", transcript_id=weekly)
    result, pipeline = _run(storage, db, job, _analysis())
    assert result == weekly
    assert pipeline.call_args.args[0]["whisper_model"] == "small"
    assert pipeline.call_args.args[0]["segments"] is None
    loaded = storage.load(weekly)
    assert loaded.title == "Weekly" and loaded.language == "de"
    assert [(s.text, s.speaker_resolved) for s in loaded.segments] == [("Hallo zusammen.", ANNA)]
    assert JobStore(db).get(job["id"]) is None

    profiles = _profiles(db)
    memory = SpeakerMemoryService(db_path=db)
    # Recognized again in the new version: recomputed from it.
    assert np.allclose(profiles[ANNA], E_ANNA, atol=1e-6)
    # Not in the new version: Boris is recomputed from "Other" alone, the
    # unnamed speaker with nothing left goes.
    other_boris = 0.9 * E_BORIS + 0.1 * E_CARL
    assert np.allclose(profiles[BORIS], other_boris / np.linalg.norm(other_boris), atol=1e-6)
    assert UNNAMED not in profiles and UNNAMED not in memory.known_speakers
    # Nobody else changes.
    assert np.array_equal(profiles[CARL], carl_before)
    assert [s.speaker_resolved for s in storage.load(other).segments] == [BORIS, CARL]


def test_the_job_of_a_recording_deleted_meanwhile_saves_nothing(world, db):
    storage, _, weekly, _, audio = world
    job = JobStore(db).add(audio, "Weekly", "small", "de", kind="transcribe_again", transcript_id=weekly)
    storage.delete(weekly)
    count = len(storage.list_all())
    _run(storage, db, job, _analysis())
    assert len(storage.list_all()) == count


# ── The queue ────────────────────────────────────────────────────────────────

def test_a_recording_has_one_job_and_deleting_it_keeps_the_audio(tmp_path):
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    audio = recordings / "weekly.wav"
    audio.write_bytes(b"RIFF")
    queue = TranscriptionQueue(JobStore(str(tmp_path / "jobs.db")), Runner(), recordings_dir=recordings)
    job = queue.add(str(audio), "Weekly", "small", None, kind="transcribe_again", transcript_id=3)
    with pytest.raises(TranscriptBusy):
        queue.add(str(audio), "Weekly", "", "en", kind="identify_speakers", transcript_id=3)
    assert queue.job_for_transcript(3)["id"] == job["id"]
    assert queue.delete_for_transcript(3) is True
    assert audio.exists() and queue.job_for_transcript(3) is None
    assert queue.delete_for_transcript(3) is False


# ── API ──────────────────────────────────────────────────────────────────────

def _install(root, repo):
    refs = root / ("models--" + repo.replace("/", "--")) / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "main").write_text("abc123")


@pytest.fixture
def api(world, db, tmp_path):
    saved = (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR)
    config.WHISPER_MODELS_DIR = tmp_path / "whisper"
    config.ALIGNMENT_MODELS_DIR = tmp_path / "alignment"
    config.RECORDINGS_DIR = tmp_path / "recordings"
    _install(config.WHISPER_MODELS_DIR, WHISPER_CATALOG["small"]["hf_repo"])
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["en"]["hf_repo"])
    queue = TranscriptionQueue(JobStore(db_path=db), Runner(), recordings_dir=config.RECORDINGS_DIR)
    queue.pause()
    storage, memory, weekly, other, audio = world
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: memory
    yield TestClient(app), queue, weekly, other
    app.dependency_overrides.clear()
    (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR) = saved


def test_transcribe_again_queues_a_job_over_the_recording(api):
    client, queue, weekly, _ = api
    r = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small", "language": "en"})
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["kind"] == "transcribe_again" and job["transcript_id"] == weekly
    assert job["title"] == "Weekly" and job["whisper_model"] == "small" and job["diarize"] is True
    r = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    assert r.status_code == 409 and r.json()["code"] == "transcript_busy"
    assert client.post("/transcripts/999/transcribe-again", json={}).status_code == 404


def test_transcribe_again_needs_the_models(api):
    client, _, weekly, _ = api
    r = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "medium"})
    assert r.status_code == 400 and r.json()["code"] == "whisper_model_missing"
    r = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small", "language": "ru"})
    assert r.status_code == 400 and r.json()["code"] == "alignment_model_missing"


def test_a_recording_in_the_queue_keeps_its_text_and_speakers(api):
    client, _, weekly, other = api
    client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    refused = [
        client.patch(f"/transcripts/{weekly}/segments/0.0/text", json={"text": "Changed."}),
        client.delete(f"/transcripts/{weekly}/segments/0.0"),
        client.post(f"/transcripts/{weekly}/speaker-assignments", json={"speaker_id": CARL, "segment_starts": [0.0]}),
        client.post(f"/transcripts/{weekly}/speaker-assignments/undo",
                    json={"speaker_id": CARL, "segment_starts": [0.0]}),
        client.post(f"/transcripts/{weekly}/possible-matches/{ANNA}/confirmed"),
        client.delete(f"/transcripts/{weekly}/possible-matches/{ANNA}/confirmed"),
    ]
    assert [(r.status_code, r.json()["code"]) for r in refused] == [(409, "transcript_busy")] * len(refused)
    assert client.patch(f"/transcripts/{weekly}", json={"title": "Renamed"}).status_code == 204
    note = {"content": {"type": "doc", "content": [{"type": "paragraph"}]}}
    assert client.put(f"/transcripts/{weekly}/note", json=note).status_code == 200
    # Other recordings are not held up.
    assert client.patch(f"/transcripts/{other}/segments/0.0/text", json={"text": "Changed."}).status_code == 204


def test_a_failed_job_leaves_the_recording_editable(api):
    client, queue, weekly, _ = api
    job = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"}).json()
    queue._store.update(job["id"], status="failed", error="boom")
    assert client.patch(f"/transcripts/{weekly}/segments/0.0/text", json={"text": "Changed."}).status_code == 204
    # Still its one job: another is refused until it is retried or deleted.
    r = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    assert r.status_code == 409 and r.json()["code"] == "transcript_busy"
    client.post(f"/queue/jobs/{job['id']}/retry")
    r = client.patch(f"/transcripts/{weekly}/segments/0.0/text", json={"text": "Again."})
    assert r.status_code == 409 and r.json()["code"] == "transcript_busy"


def test_deleting_the_recording_deletes_its_job(api):
    client, queue, weekly, _ = api
    client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    assert client.delete(f"/transcripts/{weekly}").status_code == 204
    assert queue.job_for_transcript(weekly) is None


def test_deleting_several_recordings_deletes_their_jobs(api):
    client, queue, weekly, other = api
    client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    assert client.post("/transcripts/delete", json={"ids": [weekly, other]}).status_code == 204
    assert queue.job_for_transcript(weekly) is None
    assert client.get("/transcripts").json() == []


def test_a_job_over_a_recording_keeps_its_title_and_can_be_retried(api):
    client, queue, weekly, _ = api
    job = client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"}).json()
    r = client.patch(f"/queue/jobs/{job['id']}", json={"title": "Other"})
    assert r.status_code == 400 and r.json()["code"] == "job_settings_fixed"
    assert client.patch(f"/queue/jobs/{job['id']}", json={"language": "en", "diarize": False}).status_code == 200
    queue._store.update(job["id"], status="failed", error="boom")
    r = client.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 200 and r.json()["status"] == "waiting"


def test_several_jobs_are_added_in_order_or_none_is(tmp_path):
    queue = TranscriptionQueue(JobStore(str(tmp_path / "jobs.db")), Runner(), recordings_dir=tmp_path)
    queue.pause()
    job = dict(audio_path="/a.wav", title="a", whisper_model="small", language=None, kind="transcribe_again")
    added = queue.add_many([{**job, "transcript_id": 2}, {**job, "transcript_id": 1}])
    assert [j["transcript_id"] for j in queue._store.list()] == [2, 1] == [j["transcript_id"] for j in added]
    with pytest.raises(TranscriptBusy) as busy:
        queue.add_many([{**job, "transcript_id": 3}, {**job, "transcript_id": 1}])
    assert busy.value.args == (1,)
    assert queue.job_for_transcript(3) is None and len(queue._store.list()) == 2


def test_the_list_says_which_recordings_have_speakers_and_speech(api, tmp_path):
    client, _, weekly, _ = api
    storage = TranscriptStorageService(db_path=str(tmp_path / "sonorus.db"))
    plain = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="en", diarized=False,
                                    segments=[Segment(0, 1, "Hi", "SPEAKER_00")]))
    silent = storage.save(Transcript(audio_path=str(tmp_path / "silent.wav"), language="en", diarized=False))
    listed = {item["id"]: (item["diarized"], item["has_speech"], item["language"])
              for item in client.get("/transcripts").json()}
    assert listed[weekly] == (True, True, "en")
    assert listed[plain] == (False, True, "en")
    assert listed[silent] == (False, False, "en")


def test_transcribe_again_queues_several_recordings_in_the_order_given(api, tmp_path):
    client, queue, weekly, _ = api
    storage = TranscriptStorageService(db_path=str(tmp_path / "sonorus.db"))
    audio = tmp_path / "third.wav"
    audio.write_bytes(b"RIFF")
    third = storage.save(Transcript(audio_path=str(audio), language="en", title="Third"))
    r = client.post("/transcripts/transcribe-again",
                    json={"ids": [third, weekly, third], "whisper_model": "small", "language": "en", "diarize": False})
    assert r.status_code == 200, r.text
    jobs = r.json()
    assert [(j["transcript_id"], j["title"], j["kind"]) for j in jobs] == \
        [(third, "Third", "transcribe_again"), (weekly, "Weekly", "transcribe_again")]
    assert all((j["whisper_model"], j["language"], j["diarize"]) == ("small", "en", False) for j in jobs)
    assert [j["id"] for j in queue._store.list()] == [j["id"] for j in jobs]


def test_transcribe_again_of_several_is_all_or_none(api):
    client, queue, weekly, other = api
    # Other has no audio: nothing is queued, and the refusal names it.
    r = client.post("/transcripts/transcribe-again", json={"ids": [weekly, other], "whisper_model": "small"})
    assert r.status_code == 400 and r.json()["code"] == "audio_not_found"
    assert '"Other"' in r.json()["detail"] and queue._store.list() == []
    assert client.post("/transcripts/transcribe-again", json={"ids": [weekly, 999], "whisper_model": "small"}).status_code == 404
    r = client.post("/transcripts/transcribe-again", json={"ids": [weekly], "whisper_model": "medium"})
    assert r.status_code == 400 and r.json()["code"] == "whisper_model_missing"
    assert queue._store.list() == []
    client.post(f"/transcripts/{weekly}/transcribe-again", json={"whisper_model": "small"})
    r = client.post("/transcripts/transcribe-again", json={"ids": [weekly], "whisper_model": "small"})
    assert r.status_code == 409 and r.json()["code"] == "transcript_busy" and '"Weekly"' in r.json()["detail"]
    assert client.post("/transcripts/transcribe-again", json={"ids": []}).status_code == 422
