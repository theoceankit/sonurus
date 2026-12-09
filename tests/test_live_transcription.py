"""The light pass of a live recording: where phrases are cut, and the parent
that feeds a child process the mixed tracks (child stand-ins in live_workers)."""
import threading
import time

import pytest

import live_workers
from app.services.live_transcription import (
    END_SILENCE_SEC, KEEP_SILENCE_SEC, MAX_PHRASE_SEC, LiveTranscription, next_cut,
)
from test_live_audio import Track

R = 16000


def s(seconds):
    return int(seconds * R)


# ── Where a phrase is cut ────────────────────────────────────────────────────

def test_a_phrase_is_cut_once_a_pause_follows_it():
    cut, speech = next_cut([(s(0.5), s(2.0))], s(2.0 + END_SILENCE_SEC))
    assert speech and s(2.0) <= cut <= s(2.0 + END_SILENCE_SEC)


def test_a_phrase_still_going_is_waited_for():
    assert next_cut([(s(0.5), s(2.0))], s(2.3)) == (0, False)


def test_the_cut_never_reaches_into_the_next_phrase():
    cut, _ = next_cut([(s(0.5), s(2.0)), (s(2.85), s(4.0))], s(4.2))
    assert s(2.0) <= cut <= s(2.85)


def test_sound_without_speech_is_dropped_but_its_end():
    cut, speech = next_cut([], s(5.0))
    assert not speech and cut == s(5.0) - s(KEEP_SILENCE_SEC)
    assert next_cut([], s(0.5)) == (0, False)


def test_a_long_run_without_pause_is_cut_at_its_widest_gap():
    speech = [(0, s(10.0)), (s(10.3), s(20.0)), (s(20.1), s(MAX_PHRASE_SEC))]
    cut, has_speech = next_cut(speech, s(MAX_PHRASE_SEC))
    assert has_speech and s(10.0) < cut < s(10.3)


def test_a_long_run_with_no_gap_at_all_is_taken_whole():
    assert next_cut([(0, s(MAX_PHRASE_SEC))], s(MAX_PHRASE_SEC)) == (s(MAX_PHRASE_SEC), True)


def test_at_the_end_everything_is_taken():
    assert next_cut([(s(0.5), s(2.0))], s(2.1), final=True) == (s(2.1), True)
    assert next_cut([], s(2.1), final=True) == (s(2.1), False)


# ── The parent and its child ─────────────────────────────────────────────────

class Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now


class Live:
    """A LiveTranscription with what it reports kept."""

    def __init__(self, worker, clock, **kw):
        self.texts, self.states = [], []
        self.got = threading.Event()
        self.live = LiveTranscription("base", kw.pop("language", "en"), "/models", on_text=self._text,
                                      on_state=self.states.append, worker=worker, clock=clock, poll=0.01, **kw)

    def _text(self, fragments):
        self.texts.extend(fragments)
        self.got.set()


def _wait(condition, timeout=10):
    deadline = time.time() + timeout
    while not condition() and time.time() < deadline:
        time.sleep(0.01)
    assert condition()


@pytest.fixture
def clock():
    return Clock()


def test_the_mixed_tracks_go_to_the_child_and_its_text_comes_back(tmp_path, clock):
    mic = Track(tmp_path / "mic.wav")
    live = Live(live_workers.echo_worker, clock)
    live.live.start(origin=1000.0, tracks={mic.path: 1000.0})
    try:
        _wait(lambda: live.states and live.states[-1]["state"] == "on")
        mic.write(3.0)
        clock.now = 1003.0
        _wait(lambda: live.texts)
        assert live.texts[0]["text"] == "base en" and live.texts[0]["start"] == 0.0
    finally:
        live.live.discard()


def test_finishing_sends_what_is_left_and_gives_the_whole_text(tmp_path, clock):
    mic = Track(tmp_path / "mic.wav")
    live = Live(live_workers.echo_worker, clock)
    live.live.start(origin=1000.0, tracks={mic.path: 1000.0})
    _wait(lambda: live.states and live.states[-1]["state"] == "on")
    mic.write(2.0)
    clock.now = 1002.0
    live.live.finish()
    text = live.live.result(timeout=10)
    assert text and text[-1]["end"] == pytest.approx(2.0, abs=0.01)
    assert text == live.texts


def test_a_child_that_falls_behind_is_skipped_ahead_and_the_gap_is_marked(tmp_path, clock):
    mic = Track(tmp_path / "mic.wav")
    live = Live(live_workers.slow_worker, clock, max_lag=5.0)
    live.live.start(origin=1000.0, tracks={mic.path: 1000.0})
    try:
        _wait(lambda: live.states and live.states[-1]["state"] == "on")
        mic.write(8.0)
        clock.now = 1008.0
        _wait(lambda: live.texts)
        gap = live.texts[0]
        assert gap["skipped"] is True and gap["text"] == ""
        assert gap["start"] == 0.0 and gap["end"] == pytest.approx(7.0)
        time.sleep(0.1)
        assert len(live.texts) == 1, "skipped once until it falls behind again"
    finally:
        live.live.discard()


def test_a_child_that_cannot_start_says_why(tmp_path, clock):
    live = Live(live_workers.failing_worker, clock)
    live.live.start(origin=1000.0, tracks={})
    _wait(lambda: live.states and live.states[-1]["state"] == "failed")
    assert "model is missing" in live.states[-1]["error"]
    live.live.finish()
    assert live.live.result(timeout=1) == []


def test_a_child_that_dies_is_a_failure_not_a_hang(tmp_path, clock):
    live = Live(live_workers.crashing_worker, clock)
    live.live.start(origin=1000.0, tracks={})
    _wait(lambda: live.states and live.states[-1]["state"] == "failed")
    assert "ended unexpectedly" in live.states[-1]["error"]
    live.live.discard()


def test_the_language_is_passed_to_the_child(tmp_path, clock):
    mic = Track(tmp_path / "mic.wav")
    live = Live(live_workers.echo_worker, clock, language=None)
    live.live.start(origin=1000.0, tracks={mic.path: 1000.0})
    try:
        mic.write(3.0)
        clock.now = 1003.0
        _wait(lambda: live.texts)
        assert live.texts[0]["text"] == "base None"
    finally:
        live.live.discard()
