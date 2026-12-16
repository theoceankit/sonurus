"""Transcription queue API: /queue/* and WS /ws/queue.

The pipeline is replaced by a Runner; model guards are in
test_transcription_guard.py."""
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import app.config as config
from app.api.dependencies import get_memory_service, get_storage_service, get_transcription_queue
from app.api.main import app
from app.services.job_store import JobStore
from app.services.model_service import ALIGNMENT_CATALOG, WHISPER_CATALOG
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_queue import TranscriptionQueue
from queue_helpers import Runner, wait_for


def _install(root: Path, repo: str) -> None:
    refs = root / ("models--" + repo.replace("/", "--")) / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "main").write_text("abc123")


@pytest.fixture
def api(tmp_path):
    saved = (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR)
    config.WHISPER_MODELS_DIR = tmp_path / "whisper"
    config.ALIGNMENT_MODELS_DIR = tmp_path / "alignment"
    config.RECORDINGS_DIR = tmp_path / "data" / "recordings"
    for model in ("small", config.WHISPER_MODEL):
        _install(config.WHISPER_MODELS_DIR, WHISPER_CATALOG[model]["hf_repo"])
    # English, the language these tests give a job.
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["en"]["hf_repo"])

    runner = Runner()
    queue = TranscriptionQueue(JobStore(db_path=str(tmp_path / "jobs.db")), runner,
                               recordings_dir=config.RECORDINGS_DIR)
    queue.start_worker()
    queue.pause()  # jobs wait unless a test starts the queue
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(
        db_path=str(tmp_path / "transcripts.db"))
    app.dependency_overrides[get_memory_service] = lambda: SpeakerMemoryService(
        db_path=str(tmp_path / "memory.db"))

    yield TestClient(app), queue, runner, tmp_path

    queue.stop_worker()
    app.dependency_overrides.clear()
    (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR) = saved


def _file(tmp_path, name="Team Meeting.wav") -> str:
    p = tmp_path / "in" / name
    p.parent.mkdir(exist_ok=True)
    p.write_bytes(b"RIFF\x00\x00\x00\x00WAVEfmt ")
    return str(p)


def _imports(tmp_path) -> list[Path]:
    rec = tmp_path / "data" / "recordings"
    return sorted(rec.glob("sonorus-import-*")) if rec.exists() else []


def _post(tc, tmp_path, name="Team Meeting.wav", **body):
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path, name), "whisper_model": "small", **body})
    assert r.status_code == 200, r.text
    return r.json()


# ── Adding jobs ───────────────────────────────────────────────────────────────

def test_add_copies_the_import_and_queues_a_waiting_job(api):
    tc, queue, runner, tmp_path = api
    job = _post(tc, tmp_path)
    [copy] = _imports(tmp_path)
    assert job["audio_path"] == str(copy)
    assert copy.read_bytes() == Path(_file(tmp_path)).read_bytes()
    assert (job["status"], job["title"], job["whisper_model"], job["language"]) == \
        ("waiting", "Team Meeting", "small", None)
    assert [j["id"] for j in queue.snapshot()["jobs"]] == [job["id"]]
    assert runner.started == []  # the queue is paused


def test_add_keeps_a_given_title_and_language(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path, title="Weekly sync", language="en")
    assert (job["title"], job["language"]) == ("Weekly sync", "en")


def test_add_auto_language_is_stored_as_none(api):
    tc, _, _, tmp_path = api
    assert _post(tc, tmp_path, language="auto")["language"] is None


def test_add_default_model(api):
    tc, _, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path)})
    assert r.json()["whisper_model"] == config.WHISPER_MODEL


def test_add_live_recording_is_not_copied(api):
    tc, _, _, tmp_path = api
    rec = tmp_path / "data" / "recordings" / "sonorus-rec-1.webm"
    rec.parent.mkdir(parents=True)
    rec.write_bytes(b"x")
    job = tc.post("/queue/jobs", json={"audio_path": str(rec), "whisper_model": "small"}).json()
    assert job["audio_path"] == str(rec) and job["title"] == "sonorus-rec-1"
    assert _imports(tmp_path) == []


def test_add_missing_file_is_400(api):
    tc, queue, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": str(tmp_path / "nope.wav"), "whisper_model": "small"})
    assert r.status_code == 400
    assert queue.snapshot()["jobs"] == []


def test_add_copy_failure_is_400_and_queues_nothing(api):
    tc, queue, _, tmp_path = api
    with patch("app.services.audio_store.shutil.copy2", side_effect=OSError(28, "No space left on device")):
        r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": "small"})
    assert r.status_code == 400 and r.json()["code"] == "audio_copy_failed"
    assert queue.snapshot()["jobs"] == [] and _imports(tmp_path) == []


def test_old_transcribe_endpoints_are_gone(api):
    tc, _, _, tmp_path = api
    assert tc.post("/transcribe", json={"audio_path": _file(tmp_path)}).status_code in (404, 405)
    assert tc.delete("/transcribe/x").status_code in (404, 405)


# ── Snapshot, start, pause ────────────────────────────────────────────────────

def test_get_queue_returns_the_snapshot(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    s = tc.get("/queue").json()
    assert s["type"] == "snapshot" and s["paused"] is True and s["start_mode"] == "auto"
    assert [j["id"] for j in s["jobs"]] == [job["id"]]


def test_start_runs_the_queue_and_pause_stops_it(api):
    tc, queue, runner, tmp_path = api
    runner.hold("Team Meeting")
    _post(tc, tmp_path)
    s = tc.post("/queue/start").json()
    assert s["paused"] is False
    wait_for(lambda: runner.started == ["Team Meeting"])
    s = tc.post("/queue/pause").json()
    assert s["paused"] is True
    wait_for(lambda: queue.snapshot()["running_job_id"] is None)
    assert runner.cancelled == ["Team Meeting"]
    runner.release("Team Meeting")
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"] == [])


@pytest.fixture
def recording(api, tmp_path):
    """The live recording on a fake capture and the api's queue."""
    from app.api.dependencies import get_live_recording_service
    from app.services.live_recording_service import LiveRecordingService
    from capture_fakes import FakeCapture
    tc, queue, _, _ = api
    capture = FakeCapture(config.RECORDINGS_DIR)
    service = LiveRecordingService(capture, queue, poll_interval=0.01)
    app.dependency_overrides[get_live_recording_service] = lambda: service
    yield tc, queue, capture, service
    service.shutdown()


_START = {"mic": True, "mic_device": None, "system": True, "system_source": None,
          "title": "Standup", "whisper_model": "small", "language": None}


def test_a_recording_runs_from_start_to_the_queue(recording, api):
    tc, queue, capture, service = recording
    runner = api[2]
    tc.post("/queue/start")
    r = tc.post("/audio/recording/start", json=_START)
    assert r.status_code == 200, r.text
    assert r.json()["phase"] == "live" and r.json()["title"] == "Standup"
    s = tc.get("/queue").json()
    assert s["recording"]["phase"] == "live"
    assert (s["recording"]["mic"]["on"], s["recording"]["system"]["on"]) == (True, True)
    assert (s["paused"], s["paused_by_recording"]) == (True, True)
    assert tc.post("/audio/recording/start", json=_START).status_code == 409
    r = tc.post("/audio/recording/stop")
    assert r.status_code == 200 and r.json()["phase"] == "stopping"
    wait_for(lambda: not service.is_recording())
    s = tc.get("/queue").json()
    assert s["recording"] is None
    # Queued, and the queue the recording paused runs again.
    wait_for(lambda: runner.started == ["Standup"])
    assert tc.post("/audio/recording/stop").status_code == 409


def test_a_recording_start_needs_a_source(recording):
    tc, *_ = recording
    r = tc.post("/audio/recording/start", json={**_START, "mic": False, "system": False})
    assert r.status_code == 400


def test_a_capture_that_cannot_start_is_a_400_with_its_reason(recording):
    tc, queue, capture, _ = recording
    capture.fail_start["mic"] = RuntimeError("The selected microphone is not available: x.")
    r = tc.post("/audio/recording/start", json=_START)
    assert r.status_code == 400
    assert r.json()["detail"] == "The selected microphone is not available: x."
    assert tc.get("/queue").json()["recording"] is None


@pytest.mark.parametrize("code", ["mic_permission_denied", "mic_permission_unanswered"])
def test_a_microphone_permission_is_refused_with_its_code(recording, code):
    tc, queue, capture, _ = recording
    from app.services.audio_capture_service import CapturePermissionError
    capture.fail_start["mic"] = CapturePermissionError(code, "Sonorus may not use the microphone.")
    r = tc.post("/audio/recording/start", json=_START)
    assert r.status_code == 400
    assert r.json() == {"detail": "Sonorus may not use the microphone.", "code": code}
    assert tc.get("/queue").json()["recording"] is None


def test_a_microphone_permission_refused_mid_recording_has_its_code_and_the_recording_goes_on(recording):
    tc, queue, capture, _ = recording
    from app.services.audio_capture_service import CapturePermissionError
    tc.post("/audio/recording/start", json=_START)
    tc.patch("/audio/recording/sources/mic", json={"on": False})
    capture.fail_start["mic"] = CapturePermissionError("mic_permission_unanswered", "Still waiting.")
    r = tc.patch("/audio/recording/sources/mic", json={"on": True})
    assert r.status_code == 400
    assert r.json() == {"detail": "Still waiting.", "code": "mic_permission_unanswered"}
    recording_state = tc.get("/queue").json()["recording"]
    assert (recording_state["phase"], recording_state["mic"]["on"]) == ("live", False)


def test_a_recording_with_a_missing_model_is_refused_before_it_starts(recording):
    tc, _, capture, _ = recording
    r = tc.post("/audio/recording/start", json={**_START, "whisper_model": "medium"})
    assert r.status_code == 400
    assert r.json()["code"] == "whisper_model_missing"
    assert capture.jobs == {}


def test_a_recording_in_a_language_without_an_alignment_model_is_refused_before_it_starts(recording):
    tc, _, capture, _ = recording
    r = tc.post("/audio/recording/start", json={**_START, "language": "bg"})
    assert r.status_code == 400
    assert r.json()["code"] == "language_not_supported"
    assert capture.jobs == {}


def test_a_source_is_muted_unmuted_and_switched_through_its_route(recording):
    tc, queue, capture, service = recording
    tc.post("/audio/recording/start", json=_START)
    r = tc.patch("/audio/recording/sources/mic", json={"on": False})
    assert r.status_code == 200, r.text
    assert r.json()["mic"] == {"on": False, "device": None, "available": True}
    assert tc.get("/queue").json()["recording"]["mic"]["on"] is False
    r = tc.patch("/audio/recording/sources/mic", json={"device": "alsa_input.maono"})
    assert r.json()["mic"] == {"on": False, "device": "alsa_input.maono", "available": True}
    r = tc.patch("/audio/recording/sources/mic", json={"on": True})
    assert r.json()["mic"]["on"] is True
    # A device sent as null is the default; one not sent stays as it is.
    r = tc.patch("/audio/recording/sources/mic", json={"device": None})
    assert r.json()["mic"]["device"] is None
    r = tc.patch("/audio/recording/sources/mic", json={})
    assert r.json()["mic"] == {"on": True, "device": None, "available": True}


def test_a_source_that_cannot_start_is_a_400_and_the_recording_goes_on(recording):
    tc, queue, capture, service = recording
    tc.post("/audio/recording/start", json=_START)
    tc.patch("/audio/recording/sources/mic", json={"on": False})
    capture.fail_start["mic"] = RuntimeError("The selected microphone is not available: x.")
    r = tc.patch("/audio/recording/sources/mic", json={"on": True})
    assert r.status_code == 400
    assert r.json()["detail"] == "The selected microphone is not available: x."
    recording_state = tc.get("/queue").json()["recording"]
    assert (recording_state["phase"], recording_state["mic"]["on"]) == ("live", False)


def test_sources_change_only_while_live(recording):
    tc, *_ = recording
    assert tc.patch("/audio/recording/sources/mic", json={"on": False}).status_code == 409
    assert tc.patch("/audio/recording/sources/camera", json={"on": False}).status_code == 422


def test_unavailable_system_audio_cannot_be_turned_on(recording):
    tc, queue, capture, service = recording
    capture.sources_available = False
    tc.post("/audio/recording/start", json={**_START, "system": False})
    r = tc.patch("/audio/recording/sources/system", json={"on": True})
    assert r.status_code == 400
    assert r.json()["detail"] == "No system audio can be recorded on this computer."


def test_levels_come_over_their_websocket_while_recording(recording):
    tc, queue, capture, service = recording
    tc.post("/audio/recording/start", json=_START)
    mic = next(j for j, v in capture.jobs.items() if v["kind"] == "mic")
    from test_live_recording import _tone_wav
    _tone_wav(capture.track_path(mic), -20, seconds=5)
    with tc.websocket_connect("/ws/recording/levels") as ws:
        message = ws.receive_json()
    assert message["type"] == "levels"
    assert message["mic"] == pytest.approx(-20, abs=0.5)
    assert message["system"] is None


def test_the_microphones_and_system_sources_are_listed(recording):
    tc, *_ = recording
    from app.api.dependencies import get_audio_capture_service
    from capture_fakes import FakeCapture
    app.dependency_overrides[get_audio_capture_service] = lambda: FakeCapture(None)
    assert tc.get("/audio/capture/inputs").json() == {"inputs": [{"id": "alsa_input.maono", "label": "Maono"}]}
    assert tc.get("/audio/capture/sources").json()["sources"][0]["id"] == "@DEFAULT_MONITOR@"


def test_the_window_driven_recording_routes_are_gone(api):
    tc, *_ = api
    for route in ("/queue/recording/start", "/queue/recording/stop", "/audio/capture/start",
                  "/audio/capture/stop/x", "/audio/recordings"):
        assert tc.post(route).status_code in (404, 405), route


def test_settings(api):
    tc, _, _, _ = api
    assert tc.put("/queue/settings", json={"start_mode": "manual"}).json()["start_mode"] == "manual"
    assert tc.get("/queue").json()["start_mode"] == "manual"
    assert tc.put("/queue/settings", json={"start_mode": "sometimes"}).status_code == 422


# ── Editing jobs ──────────────────────────────────────────────────────────────

def test_patch_changes_only_the_fields_sent(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path, language="en")
    r = tc.patch(f"/queue/jobs/{job['id']}", json={"title": "  Weekly sync "})
    assert r.status_code == 200
    got = r.json()
    assert (got["title"], got["whisper_model"], got["language"]) == ("Weekly sync", "small", "en")
    got = tc.patch(f"/queue/jobs/{job['id']}", json={"language": "auto", "whisper_model": config.WHISPER_MODEL}).json()
    assert (got["language"], got["whisper_model"]) == (None, config.WHISPER_MODEL)


def test_patch_validation(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    url = f"/queue/jobs/{job['id']}"
    assert tc.patch(url, json={"title": "   "}).status_code == 422
    assert tc.patch(url, json={"title": "x" * 201}).status_code == 422
    r = tc.patch(url, json={"whisper_model": "tiny"})
    assert r.status_code == 400 and "tiny" in r.json()["detail"]
    lang = "ru"  # not installed here
    r = tc.patch(url, json={"language": lang})
    assert r.status_code == 400 and "lignment" in r.json()["detail"]
    assert tc.patch("/queue/jobs/nope", json={"title": "x"}).status_code == 404


def test_patch_the_running_job_is_409(api):
    tc, _, runner, tmp_path = api
    runner.hold("Team Meeting")
    job = _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: runner.started == ["Team Meeting"])
    r = tc.patch(f"/queue/jobs/{job['id']}", json={"title": "x"})
    assert r.status_code == 409
    assert r.json() == {"detail": "This job has started and can no longer be changed.", "code": "job_running"}
    runner.release("Team Meeting")


def test_delete_removes_the_job_and_its_audio(api):
    tc, queue, _, tmp_path = api
    job = _post(tc, tmp_path)
    r = tc.delete(f"/queue/jobs/{job['id']}")
    assert r.status_code == 200 and r.json() == {"deleted": True}
    assert queue.snapshot()["jobs"] == [] and _imports(tmp_path) == []
    assert Path(_file(tmp_path)).exists()  # the user's original stays
    assert tc.delete(f"/queue/jobs/{job['id']}").status_code == 404


def test_delete_several_removes_them_in_one_request(api):
    tc, queue, runner, tmp_path = api
    runner.hold("A")
    a = _post(tc, tmp_path, "A.wav")
    b = _post(tc, tmp_path, "B.wav")
    c = _post(tc, tmp_path, "C.wav")
    tc.post("/queue/start")
    wait_for(lambda: runner.started == ["A"])
    r = tc.post("/queue/jobs/delete", json={"ids": [a["id"], b["id"], "nope"]})
    assert r.status_code == 200 and r.json() == {"deleted": 2}
    assert runner.cancelled == ["A"]
    wait_for(lambda: [j["id"] for j in queue.snapshot()["jobs"]] in ([c["id"]], []))
    assert len(_imports(tmp_path)) <= 1


def test_delete_several_needs_ids(api):
    tc, *_ = api
    assert tc.post("/queue/jobs/delete", json={"ids": []}).status_code == 422
    assert tc.post("/queue/jobs/delete", json={"ids": ["gone"]}).json() == {"deleted": 0}


def test_retry(api):
    tc, queue, runner, tmp_path = api
    runner.outcomes["Team Meeting"] = RuntimeError("boom")
    job = _post(tc, tmp_path)
    assert tc.post(f"/queue/jobs/{job['id']}/retry").status_code == 409  # not failed
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"][0]["status"] == "failed")
    r = tc.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 200 and r.json()["status"] in ("waiting", "running")
    assert tc.post("/queue/jobs/nope/retry").status_code == 404


def test_order(api):
    tc, _, _, tmp_path = api
    a, b = _post(tc, tmp_path, "a.wav"), _post(tc, tmp_path, "b.wav")
    s = tc.put("/queue/order", json={"job_ids": [b["id"], a["id"]]}).json()
    assert [j["id"] for j in s["jobs"]] == [b["id"], a["id"]]
    assert tc.put("/queue/order", json={"job_ids": [a["id"]]}).status_code == 400


# ── Waveform of a job ───────────────────────────────────────────────────────

def test_a_jobs_waveform_has_its_levels_and_its_length(api):
    import numpy as np
    from app.api.routers import transcription as router
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    levels = np.full(20 * 90, -20.0, dtype=np.float32)    # 90 s, 20 windows a second
    with patch.object(router, "ensure_levels", return_value=levels) as ensure:
        r = tc.get(f"/queue/jobs/{job['id']}/waveform", params={"bars": 30})
    assert r.status_code == 200
    body = r.json()
    assert body["duration"] == 90 and len(body["levels"]) == 30
    assert ensure.call_args.args[0] == job["audio_path"]


def test_the_waveform_of_a_job_not_in_the_queue_is_404(api):
    tc, *_ = api
    assert tc.get("/queue/jobs/nope/waveform", params={"bars": 30}).status_code == 404


def test_the_waveform_of_a_job_whose_audio_is_gone_is_404(api):
    from app.api.routers import transcription as router
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    with patch.object(router, "ensure_levels", side_effect=FileNotFoundError):
        assert tc.get(f"/queue/jobs/{job['id']}/waveform", params={"bars": 30}).status_code == 404


def test_audio_that_cannot_be_read_is_500(api):
    from app.api.routers import transcription as router
    from app.services.waveform import WaveformError
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    with patch.object(router, "ensure_levels", side_effect=WaveformError("bad")):
        assert tc.get(f"/queue/jobs/{job['id']}/waveform", params={"bars": 30}).status_code == 500


# ── WebSocket ─────────────────────────────────────────────────────────────────

def test_ws_sends_a_snapshot_then_changes_and_job_events(api):
    tc, _, _, tmp_path = api
    with tc.websocket_connect("/ws/queue") as ws:
        first = ws.receive_json()
        assert first["type"] == "snapshot" and first["jobs"] == []
        job = _post(tc, tmp_path)
        assert ws.receive_json()["jobs"][0]["id"] == job["id"]
        tc.post("/queue/start")
        seen = []
        while not any(e["type"] == "job_done" for e in seen):
            seen.append(ws.receive_json())
        done = next(e for e in seen if e["type"] == "job_done")
        assert (done["job_id"], done["title"]) == (job["id"], "Team Meeting")
        assert any(e["type"] == "snapshot" and e["step"] == "Transcribing audio…" for e in seen)


def test_ws_gives_a_window_that_connects_mid_job_its_text_so_far(api):
    tc, queue, runner, tmp_path = api
    runner.hold("Team Meeting")
    runner.texts["Team Meeting"] = [{"start": 0.0, "end": 24.3, "text": "Hello there."}]
    job = _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: tc.get("/queue").json()["progress"] is not None)
    wait_for(lambda: (queue.text_event() or {}).get("fragments"))
    with tc.websocket_connect("/ws/queue") as ws:
        snapshot = ws.receive_json()
        assert snapshot["type"] == "snapshot" and snapshot["running_job_id"] == job["id"]
        assert snapshot["progress"]["fraction"] > 0
        text = ws.receive_json()
        assert text == {"type": "text_fragments", "owner": {"job_id": job["id"]}, "at": 0, "reset": True,
                        "fragments": [{"start": 0.0, "end": 24.3, "text": "Hello there."}]}
        runner.release("Team Meeting")
        seen = []
        while not any(e["type"] == "job_done" for e in seen):
            seen.append(ws.receive_json())
        cleared = [e for e in seen if e["type"] == "text_fragments"]
        assert cleared and cleared[-1]["reset"] and cleared[-1]["fragments"] == []


# ── Guards elsewhere ──────────────────────────────────────────────────────────

class _Idle:
    def is_recording(self):
        return False


def test_speaker_delete_is_409_only_while_a_job_runs(api):
    from app.api.dependencies import get_live_recording_service
    tc, _, runner, tmp_path = api
    app.dependency_overrides[get_live_recording_service] = lambda: _Idle()
    runner.hold("Team Meeting")
    _post(tc, tmp_path)
    assert tc.delete("/speakers/some-id").status_code == 404  # queued job: no 409
    tc.post("/queue/start")
    wait_for(lambda: runner.started == ["Team Meeting"])
    assert tc.delete("/speakers/some-id").status_code == 409
    runner.release("Team Meeting")


def test_data_reset_is_409_while_a_job_runs_and_clears_a_paused_queue(api):
    from app.api.dependencies import get_live_recording_service
    tc, queue, runner, tmp_path = api
    app.dependency_overrides[get_live_recording_service] = lambda: _Idle()
    runner.hold("a")
    _post(tc, tmp_path, "a.wav"), _post(tc, tmp_path, "b.wav")
    tc.post("/queue/start")
    wait_for(lambda: runner.started == ["a"])
    assert tc.post("/data/reset").status_code == 409
    tc.post("/queue/pause")
    wait_for(lambda: queue.snapshot()["running_job_id"] is None)
    r = tc.post("/data/reset")
    assert r.status_code == 200, r.text
    assert queue.snapshot()["jobs"] == [] and _imports(tmp_path) == []
    runner.release("a")


# ── Missing models: retry, deleting a model a job uses ─────────────────────────

def test_retry_refuses_a_job_whose_model_is_not_installed(api):
    tc, queue, runner, tmp_path = api
    runner.outcomes["Team Meeting"] = RuntimeError("boom")
    job = _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"][0]["status"] == "failed")
    tc.post("/queue/pause")
    import shutil
    shutil.rmtree(config.WHISPER_MODELS_DIR / ("models--" + WHISPER_CATALOG["small"]["hf_repo"].replace("/", "--")))

    r = tc.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 400
    assert r.json() == {"detail": 'Whisper model "small" is not installed. Download it in Settings.',
                        "code": "whisper_model_missing"}
    assert queue.snapshot()["jobs"][0]["status"] == "failed"


def test_retry_refuses_a_job_without_the_diarization_model(api, monkeypatch):
    tc, queue, runner, tmp_path = api
    runner.outcomes["Team Meeting"] = RuntimeError("boom")
    job = _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"][0]["status"] == "failed")
    tc.post("/queue/pause")
    import app.diarization_model as diarization_model
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", tmp_path / "gone")

    r = tc.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 400
    assert "Reinstall Sonorus" in r.json()["detail"]
    assert r.json()["code"] == "diarization_model_missing"


def test_a_model_the_running_job_uses_cannot_be_deleted(api):
    tc, queue, runner, tmp_path = api
    _install(config.WHISPER_MODELS_DIR, WHISPER_CATALOG["base"]["hf_repo"])
    runner.hold("Team Meeting")
    _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["running_job_id"] is not None)

    r = tc.delete("/models/small")
    assert r.status_code == 409
    assert r.json()["detail"] == "In use by the running transcription"
    assert tc.delete("/models/base").status_code == 200   # not the running job's model

    runner.release("Team Meeting")
    wait_for(lambda: queue.snapshot()["running_job_id"] is None)
    assert tc.delete("/models/small").status_code == 200


def test_the_alignment_model_of_the_running_job_cannot_be_deleted(api):
    tc, queue, runner, tmp_path = api
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["ru"]["hf_repo"])
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["ja"]["hf_repo"])
    runner.hold("Team Meeting")
    _post(tc, tmp_path, language="ru")
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["running_job_id"] is not None)

    r = tc.delete("/models/ru")
    assert r.status_code == 409 and r.json()["detail"] == "In use by the running transcription"
    assert tc.delete("/models/ja").status_code == 200
    runner.release("Team Meeting")


def test_an_auto_detect_job_does_not_hold_an_alignment_model(api):
    tc, queue, runner, tmp_path = api
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["ru"]["hf_repo"])
    runner.hold("Team Meeting")
    _post(tc, tmp_path)                       # language auto → null
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["running_job_id"] is not None)
    assert tc.delete("/models/ru").status_code == 200
    runner.release("Team Meeting")


# ── Refusals: a code next to a message without paths ──────────────────────────

def test_a_missing_file_is_refused_by_name_with_a_code(api):
    tc, _, _, tmp_path = api
    path = tmp_path / "in" / "nope.wav"
    r = tc.post("/queue/jobs", json={"audio_path": str(path), "whisper_model": "small"})
    assert r.status_code == 400
    assert r.json() == {"detail": '"nope.wav" could not be found.', "code": "audio_not_found"}


def test_an_unreadable_file_is_refused_by_name_with_a_code(api):
    tc, _, _, tmp_path = api
    path = _file(tmp_path)
    with patch("app.api.routers.transcription.os.access", return_value=False):
        r = tc.post("/queue/jobs", json={"audio_path": path, "whisper_model": "small"})
    assert r.status_code == 400
    assert r.json() == {"detail": '"Team Meeting.wav" could not be read.', "code": "audio_not_readable"}


def test_a_failed_copy_is_refused_without_the_os_error(api):
    tc, _, _, tmp_path = api
    with patch("app.services.audio_store.shutil.copy2", side_effect=OSError(28, f"No space left: {tmp_path}")):
        r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": "small"})
    assert r.status_code == 400
    assert r.json() == {"detail": '"Team Meeting.wav" could not be copied.', "code": "audio_copy_failed"}


def test_a_missing_whisper_model_is_refused_with_its_code(api):
    tc, _, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": "medium"})
    assert r.status_code == 400
    assert r.json() == {"detail": 'Whisper model "medium" is not installed. Download it in Settings.',
                        "code": "whisper_model_missing"}


def test_a_missing_alignment_model_is_refused_with_its_code(api):
    tc, _, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": "small", "language": "ru"})
    assert r.status_code == 400
    assert r.json()["code"] == "alignment_model_missing"


# A language with no alignment model (Bulgarian) or no language at all ("xx")
# could only fail after transcribing the whole file: refused up front.
@pytest.mark.parametrize("language", ["bg", "xx"])
def test_a_language_without_an_alignment_model_is_refused_with_its_code(api, language):
    tc, queue, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": "small", "language": language})
    assert r.status_code == 400
    assert r.json()["code"] == "language_not_supported"
    assert f'"{language}"' in r.json()["detail"]
    assert queue.snapshot()["jobs"] == []
    assert _imports(tmp_path) == []


@pytest.mark.parametrize("language", [None, "", "auto"])
def test_auto_detect_is_not_refused_for_its_language(api, language):
    tc, _, _, tmp_path = api
    assert _post(tc, tmp_path, language=language)["language"] is None


def test_an_edit_to_a_language_without_an_alignment_model_is_refused(api):
    tc, queue, _, tmp_path = api
    job = _post(tc, tmp_path)
    r = tc.patch(f"/queue/jobs/{job['id']}", json={"language": "bg"})
    assert r.status_code == 400 and r.json()["code"] == "language_not_supported"
    assert queue.snapshot()["jobs"][0]["language"] is None


def test_retry_refuses_a_job_whose_language_has_no_alignment_model(api):
    tc, queue, runner, tmp_path = api
    runner.outcomes["Team Meeting"] = RuntimeError("boom")
    job = _post(tc, tmp_path)
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"][0]["status"] == "failed")
    tc.post("/queue/pause")
    queue._store.update(job["id"], language="bg")  # stored before the check existed

    r = tc.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 400 and r.json()["code"] == "language_not_supported"
    assert queue.snapshot()["jobs"][0]["status"] == "failed"


def test_an_edit_to_a_missing_model_is_refused_with_its_code(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    r = tc.patch(f"/queue/jobs/{job['id']}", json={"whisper_model": "medium"})
    assert r.status_code == 400 and r.json()["code"] == "whisper_model_missing"


def test_other_errors_keep_the_plain_detail(api):
    tc, _, _, _ = api
    assert tc.patch("/queue/jobs/nope", json={"title": "x"}).json() == {"detail": "Job not found"}


# ── A model outside the Whisper catalog ───────────────────────────────────────

_UNKNOWN = ["nonexistent", "en", "diarize"]  # "en" and "diarize" are models of other catalogs


def _unknown_refusal(model_id):
    return {"detail": f'Whisper model "{model_id}" is not available. Choose another model in Transcription settings.',
            "code": "whisper_model_unknown"}


@pytest.mark.parametrize("model_id", _UNKNOWN)
def test_add_with_an_unknown_model_is_refused(api, model_id):
    tc, queue, _, tmp_path = api
    r = tc.post("/queue/jobs", json={"audio_path": _file(tmp_path), "whisper_model": model_id})
    assert r.status_code == 400
    assert r.json() == _unknown_refusal(model_id)
    assert queue.snapshot()["jobs"] == [] and _imports(tmp_path) == []


@pytest.mark.parametrize("model_id", _UNKNOWN)
def test_patch_to_an_unknown_model_is_refused(api, model_id):
    tc, queue, _, tmp_path = api
    job = _post(tc, tmp_path)
    r = tc.patch(f"/queue/jobs/{job['id']}", json={"whisper_model": model_id})
    assert r.status_code == 400
    assert r.json() == _unknown_refusal(model_id)
    assert queue.snapshot()["jobs"][0]["whisper_model"] == "small"


def test_retry_refuses_a_job_whose_model_left_the_catalog(api):
    tc, queue, runner, tmp_path = api
    runner.outcomes["Old"] = RuntimeError("boom")
    job = queue.add(audio_path=_file(tmp_path), title="Old", whisper_model="large-v0", language=None)
    tc.post("/queue/start")
    wait_for(lambda: queue.snapshot()["jobs"][0]["status"] == "failed")
    tc.post("/queue/pause")

    r = tc.post(f"/queue/jobs/{job['id']}/retry")
    assert r.status_code == 400
    assert r.json() == _unknown_refusal("large-v0")
    assert queue.snapshot()["jobs"][0]["status"] == "failed"


@pytest.mark.parametrize("model_id", _UNKNOWN)
def test_a_recording_with_an_unknown_model_is_refused_before_it_starts(recording, model_id):
    tc, _, capture, _ = recording
    r = tc.post("/audio/recording/start", json={**_START, "whisper_model": model_id})
    assert r.status_code == 400
    assert r.json() == _unknown_refusal(model_id)
    assert capture.jobs == {}


# ── Live text ────────────────────────────────────────────────────────────────

def test_a_job_from_a_recording_gives_its_live_text(api):
    tc, queue, _, tmp_path = api
    text = [{"start": 0.0, "end": 1.5, "text": "Hello."}, {"start": 1.5, "end": 70.0, "text": "", "skipped": True}]
    job = queue.add(audio_path=_file(tmp_path), title="Standup", whisper_model="small", language=None,
                    live_text=text)
    assert tc.get("/queue").json()["jobs"][-1]["has_live_text"] is True
    r = tc.get(f"/queue/jobs/{job['id']}/live-text")
    assert r.status_code == 200 and r.json() == {"fragments": text}


def test_a_job_without_live_text_gives_none(api):
    tc, _, _, tmp_path = api
    job = _post(tc, tmp_path)
    assert job["has_live_text"] is False
    assert tc.get(f"/queue/jobs/{job['id']}/live-text").json() == {"fragments": []}


def test_the_live_text_of_a_job_not_in_the_queue_is_404(api):
    tc, *_ = api
    assert tc.get("/queue/jobs/nope/live-text").status_code == 404


def test_a_recording_started_with_a_missing_live_model_records_and_says_so(api, tmp_path):
    from app.api.dependencies import get_live_recording_service, make_live_transcription
    from app.services.live_recording_service import LiveRecordingService
    from capture_fakes import FakeCapture
    tc, queue, _, _ = api
    service = LiveRecordingService(FakeCapture(config.RECORDINGS_DIR), queue, poll_interval=0.01,
                                   live_factory=make_live_transcription)
    app.dependency_overrides[get_live_recording_service] = lambda: service
    try:
        # "base" is not installed in these tests.
        r = tc.post("/audio/recording/start", json={**_START, "live_model": "base"})
        assert r.status_code == 200, r.text
        assert r.json()["live"] == {"state": "model_missing", "error": None}
        assert r.json()["job_id"]
    finally:
        service.shutdown()
