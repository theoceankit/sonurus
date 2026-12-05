"""The progress of a running job: the share done, the time it has run, about
how long is left, and the weights of its steps."""
import pytest

from app.services.job_progress import (
    CPU_WEIGHTS, DEFAULT_SECONDS, DEFAULT_WEIGHTS, GPU_WEIGHTS, TIME_SHARE_CAP, JobProgress, default_weights,
    expected_seconds, weights_from_history,
)
from app.services.job_steps import steps_of

STEPS = ["load", "transcribe", "align", "build"]
EVEN = {"load": 1, "transcribe": 1, "align": 1, "build": 1}


def progress(weights=EVEN, steps=STEPS):
    return JobProgress(steps, weights, now=100.0)


def test_nothing_is_done_before_the_first_step():
    assert progress().fraction() == 0


def test_the_share_counts_the_steps_before_and_the_part_of_the_current_one():
    p = progress()
    p.enter("load", 100)
    p.enter("transcribe", 110)
    p.set_share(0.5)
    assert p.fraction() == pytest.approx(1.5 / 4)


def test_a_heavier_step_counts_for_more():
    p = progress({"load": 1, "transcribe": 6, "align": 2, "build": 1})
    p.enter("align", 100)
    assert p.fraction() == pytest.approx(7 / 10)


def test_the_share_of_a_step_never_goes_back():
    p = progress()
    p.enter("transcribe", 100)
    p.set_share(0.6)
    p.set_share(0.4)
    assert p.fraction() == pytest.approx(1.6 / 4)


def test_a_step_entered_again_keeps_its_share():
    p = progress()
    p.enter("transcribe", 100)
    p.set_share(0.6)
    p.enter("transcribe", 101)
    assert p.fraction() == pytest.approx(1.6 / 4)


def test_a_skipped_step_counts_as_done():
    # No speech: alignment and diarization are skipped, the job goes on to build.
    p = progress()
    p.enter("build", 100)
    assert p.fraction() == pytest.approx(3 / 4)


def test_a_step_the_job_does_not_have_is_ignored():
    p = progress()
    p.enter("transcribe", 100)
    p.enter("voices", 101)
    p.set_share(0.5)
    assert p.fraction() == pytest.approx(1.5 / 4)


def test_elapsed_runs_from_the_start_of_the_job():
    p = progress()
    assert p.elapsed(now=172.5) == pytest.approx(72.5)


def test_no_estimate_until_five_percent_and_twenty_seconds():
    p = progress()
    p.enter("transcribe", 100)
    p.set_share(0.1)               # 27.5 %, but only 10 s in
    assert p.remaining(now=110) is None
    p2 = progress({"load": 1, "transcribe": 99, "align": 0, "build": 0})
    p2.enter("load", 100)
    p2.set_share(0.5)             # 0.5 %, 60 s in
    assert p2.remaining(now=160) is None


def test_the_estimate_is_the_rest_at_the_pace_so_far():
    p = progress()
    p.enter("align", 100)          # half done after 60 s
    assert p.remaining(now=160) == pytest.approx(60)


def test_the_estimate_counts_down_while_nothing_reports():
    p = progress()
    p.enter("align", 100)
    assert p.remaining(now=160) == pytest.approx(60)
    # 20 s later still at a half: the pace says 80 s, the clock says 40 s.
    assert p.remaining(now=180) == pytest.approx(40)


def test_the_estimate_goes_down_at_once_when_the_job_speeds_up():
    p = progress()
    p.enter("align", 100)
    assert p.remaining(now=160) == pytest.approx(60)
    p.enter("build", 165)          # three quarters after 65 s: about 22 s left
    assert p.remaining(now=165) == pytest.approx(65 / 3)


def test_the_estimate_goes_up_only_when_it_is_a_minute_off():
    p = progress()
    p.enter("align", 100)
    assert p.remaining(now=160) == pytest.approx(60)
    # Still a half at 200 s: the pace says 100 s, the shown count 20 s — up.
    assert p.remaining(now=200) == pytest.approx(100)


def test_a_small_rise_of_the_pace_does_not_raise_the_estimate():
    p = progress()
    p.enter("align", 100)
    assert p.remaining(now=160) == pytest.approx(60)
    # At 170 s the pace says 70 s, the shown count 50 s: within a minute, it stays.
    assert p.remaining(now=170) == pytest.approx(50)


def test_the_estimate_never_goes_below_zero():
    p = progress()
    p.enter("build", 100)
    p.set_share(0.99)
    assert p.remaining(now=200) is not None
    assert p.remaining(now=10_000) >= 0


def test_durations_of_the_steps_are_kept():
    p = progress()
    p.enter("load", 100)
    p.enter("transcribe", 106)
    p.enter("build", 130)
    p.finish(now=131)
    assert p.durations == pytest.approx({"load": 6, "transcribe": 24, "build": 1})


def test_fragments_are_kept_in_order():
    p = progress()
    assert p.add_fragments([{"start": 0, "end": 1, "text": "a"}]) == 0
    assert p.add_fragments([{"start": 1, "end": 2, "text": "b"}, {"start": 2, "end": 3, "text": "c"}]) == 1
    assert [f["text"] for f in p.fragments] == ["a", "b", "c"]


# ── Weights ─────────────────────────────────────────────────────────────────

def test_without_history_the_default_weights():
    assert weights_from_history([], DEFAULT_WEIGHTS) == DEFAULT_WEIGHTS


def test_weights_are_the_median_shares_of_past_jobs():
    history = [
        {"load": 10, "transcribe": 80, "build": 10},
        {"load": 5, "transcribe": 90, "build": 5},
        {"load": 20, "transcribe": 60, "build": 20},
    ]
    weights = weights_from_history(history, DEFAULT_WEIGHTS)
    assert weights["load"] == pytest.approx(0.10)
    assert weights["transcribe"] == pytest.approx(0.80)
    assert weights["build"] == pytest.approx(0.10)


def test_a_step_no_past_job_ran_keeps_its_default_share():
    weights = weights_from_history([{"load": 50, "transcribe": 50}], {"load": 1, "transcribe": 1, "save": 2})
    assert weights["save"] == pytest.approx(0.5)


def test_every_step_of_every_kind_has_a_default_weight():
    for kind in ("transcribe", "transcribe_again", "identify_speakers"):
        for diarize in (True, False):
            for step in steps_of(kind, diarize):
                assert DEFAULT_WEIGHTS[step] > 0


def test_the_defaults_follow_the_device():
    assert default_weights("cuda") == GPU_WEIGHTS and default_weights("cpu") == CPU_WEIGHTS
    assert default_weights(None) == DEFAULT_WEIGHTS
    # Diarization is the slow part on the CPU.
    assert CPU_WEIGHTS["diarize"] > GPU_WEIGHTS["diarize"]


# ── Steps that report no share ──────────────────────────────────────────────

def test_loading_the_models_fills_by_the_time_it_usually_takes():
    p = progress()
    p.expected = {"load": 6.0}
    p.enter("load", 100)
    assert p.fraction(now=103) == pytest.approx(0.5 / 4)
    # Never all of it by the clock alone: the next step says it is done.
    assert p.fraction(now=200) == pytest.approx(TIME_SHARE_CAP / 4)


def test_a_step_that_reports_its_share_is_not_filled_by_the_clock():
    p = progress()
    p.expected = {"transcribe": 10.0}
    p.enter("transcribe", 100)
    assert p.fraction(now=105) == 0.25
    p.set_share(0.2)
    assert p.fraction(now=105) == pytest.approx(1.2 / 4)


def test_without_a_time_the_fraction_is_what_was_reported():
    p = progress()
    p.expected = {"load": 6.0}
    p.enter("load", 100)
    assert p.fraction() == 0


def test_the_usual_times_of_steps_that_report_no_share():
    history = [{"load": 6, "transcribe": 20}, {"load": 4, "transcribe": 30}, {"load": 5, "transcribe": 25}]
    assert expected_seconds(history) == {**DEFAULT_SECONDS, "load": 5}
    assert expected_seconds([]) == DEFAULT_SECONDS
