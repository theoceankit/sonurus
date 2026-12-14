"""Events of downloads (models, the GPU pack) for their WebSockets: any number of
connections may follow one download, each from its own position."""
import asyncio
import threading
from collections import deque

from fastapi import WebSocket, WebSocketDisconnect

FINAL_EVENTS = ("done", "error", "cancelled")


class DownloadEvents:
    """The events of one download, for any number of WebSockets. Each reads from its
    own position, so a connection that drops loses nothing for the next one; a new
    connection starts at the latest event, which after the end is how it ended."""

    def __init__(self):
        self._events: list[dict] = []
        self._changed = threading.Condition()

    def put(self, event: dict) -> None:
        with self._changed:
            self._events.append(event)
            self._changed.notify_all()

    def latest(self) -> int:
        with self._changed:
            return max(len(self._events) - 1, 0)

    def get(self, index: int, timeout: float) -> dict | None:
        """The event at index, waiting up to timeout for it; None if it did not come."""
        with self._changed:
            self._changed.wait_for(lambda: len(self._events) > index, timeout)
            return self._events[index] if len(self._events) > index else None


class DownloadJobs:
    """job_id → its events. A finished download stays for the last `kept`, so a
    connection after a fast end still gets how it ended."""

    def __init__(self, kept: int = 16):
        self._kept = kept
        self._lock = threading.Lock()
        self._jobs: dict[str, DownloadEvents] = {}
        self._finished: deque[str] = deque()

    def start(self, job_id: str) -> DownloadEvents:
        events = DownloadEvents()
        with self._lock:
            self._jobs[job_id] = events
        return events

    def get(self, job_id: str) -> DownloadEvents | None:
        with self._lock:
            return self._jobs.get(job_id)

    def finish(self, job_id: str) -> None:
        with self._lock:
            self._finished.append(job_id)
            while len(self._finished) > self._kept:
                self._jobs.pop(self._finished.popleft(), None)


async def stream(websocket: WebSocket, events: DownloadEvents | None, heartbeat: float) -> None:
    """Send the events of a download from the latest one until how it ended, with a
    heartbeat whenever none comes for `heartbeat` seconds."""
    await websocket.accept()
    if events is None:
        await websocket.send_json({"type": "error", "message": "Unknown job"})
        await websocket.close()
        return
    index = events.latest()
    try:
        while True:
            # Wait on the default thread pool, never on a download executor: with
            # every download worker busy, reads queued there would never run.
            event = await asyncio.to_thread(events.get, index, heartbeat)
            if event is None:
                await websocket.send_json({"type": "heartbeat"})
                continue
            index += 1
            await websocket.send_json(event)
            if event["type"] in FINAL_EVENTS:
                break
    except WebSocketDisconnect:
        pass
