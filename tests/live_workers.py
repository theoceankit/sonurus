"""Stand-ins for the light pass of a live recording, run in a spawned child
process (app.services.live_transcription). No app imports: in CI the ML
libraries are not installed, and the conftest stubs exist only in the parent.
"""
import time


def echo_worker(args, conn):
    """Ready at once; each piece of sound becomes one fragment saying how long
    it was, in the recording's time."""
    audio = args["audio"]
    conn.send(("ready",))
    while True:
        message = audio.get()
        if message[0] == "audio":
            _, start, data = message
            end = round(start + len(data) / 2 / 16000, 2)
            conn.send(("text", [{"start": round(start, 2), "end": end, "text": f"{args['model']} {args['language']}"}]))
            conn.send(("at", end))
        elif message[0] == "flush":
            conn.send(("flushed",))
            return


def slow_worker(args, conn):
    """Ready, then never gets anywhere: the parent must skip ahead."""
    conn.send(("ready",))
    time.sleep(60)


def failing_worker(args, conn):
    conn.send(("error", "Live transcription could not start: model is missing"))


def crashing_worker(args, conn):
    import os
    conn.send(("ready",))
    os._exit(3)
