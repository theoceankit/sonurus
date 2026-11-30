"""app/lifeline.py: a backend started by the app ends when the app is gone.

The app holds the write end of the backend's stdin and never writes; the
pipe reaches EOF only when the app's process is gone, however it ended.
"""
import os
import signal
import threading

from app.lifeline import request_shutdown, watch_lifeline


def test_eof_of_the_lifeline_asks_for_shutdown():
    read_fd, write_fd = os.pipe()
    gone = threading.Event()
    with os.fdopen(read_fd, "rb") as stream:
        thread = watch_lifeline(stream, on_gone=gone.set)
        os.close(write_fd)
        assert gone.wait(2)
        thread.join(2)


def test_an_open_lifeline_asks_for_nothing():
    read_fd, write_fd = os.pipe()
    gone = threading.Event()
    with os.fdopen(read_fd, "rb") as stream:
        thread = watch_lifeline(stream, on_gone=gone.set)
        assert thread.daemon
        assert not gone.wait(0.3)
        # The reader holds the stream until EOF: end it before the stream closes.
        os.close(write_fd)
        thread.join(2)


def test_shutdown_is_the_usual_one_then_a_hard_exit_if_it_hangs():
    calls = []

    request_shutdown(
        grace=7,
        raise_signal=lambda sig: calls.append(("signal", sig)),
        sleep=lambda seconds: calls.append(("sleep", seconds)),
        hard_exit=lambda code: calls.append(("exit", code)),
    )

    assert calls == [("signal", signal.SIGTERM), ("sleep", 7), ("exit", 1)]
