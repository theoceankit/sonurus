---
sidebar_position: 20
---

# EventLinkService

`app/services/event_link_service.py` (`EventLinkService`) links a recording to the calendar event it is
of. A link keeps a snapshot of the event, so the recording shows it when the event is gone from the
calendar, the calendar was removed or the computer is offline. The events come from the cache of
[CalendarService](CalendarService.md); the snapshot is a row of `recording_events`, written and read by
[TranscriptStorageService](TranscriptStorageService.md). Data: [Calendar](../data-models.md#calendar);
routes: `PUT` and `DELETE /transcripts/{id}/event` ([Transcripts](../api/endpoints.md#transcripts)).

## The snapshot

`{calendar_id, calendar_name, uid, title, start, end, organizer, attendees}`: the cached event as it was
when the recording was linked, times in UTC ISO 8601, `organizer` `{name, email}` or `null`,
`attendees` `[{name, email}]` as the feed gave them (the case of an address is kept). `calendar_name` is
the calendar's name then, or "Calendar" for one without a name. Nothing but Link, Change event and
Unlink changes it: a refresh that drops the event, a removed calendar and the cache cleared by Delete
all data leave it as it is.

## Linking a live recording

`snapshot_for(started_at, ended_at)` reads the cached events that overlap the recording, of every
calendar, and takes the one `best_event()` picks:

- the event that overlaps the recording most; one that only touches it (ends as it starts) does not
  overlap it;
- on a tie, the event that starts first, then the first in the order of the cache (start, the order of
  the calendars, uid);
- times are compared as instants: the recording's are local time with its offset, the events' UTC.

No times (an import), no calendar, or no overlap: no event. The queue's job asks for it right before it
saves a new live recording, and `TranscriptStorageService.save(…, event=…)` writes the link in the same
transaction as the transcript (`transcription_job.make_job_runner()`, `event_for`). A failure there is
logged and the recording is saved without a link. Only this first save links on its own: Transcribe
again and Identify speakers keep the link the recording has, and nothing links a recording again later,
so a recording the user unlinked stays unlinked. An event that reached the cache only after the
recording was saved (a feed slow to update) is linked by hand. The recording's title is never changed
by a link.

## By hand

- `link(transcript_id, calendar_id, uid, start)` — Link to event and Change event. The event is looked
  up in the cache by its calendar, uid and start (any offset; the start tells the occurrence of a
  recurring event) and its snapshot replaces the recording's link. An event the cache does not have
  raises `EventNotCached` (`409`), an unknown recording `RecordingNotFound` (`404`).
- `unlink(transcript_id)` — deletes the link; a recording without one is left as it is.
- `get(transcript_id)` — the snapshot, or `None`.

Deleting a recording deletes its link (`delete_many()`), and Delete all data deletes every link
(`clear()`).
