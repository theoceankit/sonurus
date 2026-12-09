---
sidebar_position: 19
---

# CalendarService

`app/services/calendar_service.py` (`CalendarService`) keeps the calendars the user added in Settings →
Integrations and the cache of their events, for recordings to be linked to the meetings they are of.
`app/services/calendar_feed.py` reads a feed; `electron/calendars.js` fetches the feeds of addresses.
Data: [Calendar](../data-models.md#calendar); routes: [Calendars](../api/endpoints.md#calendars).
[EventLinkService](EventLinkService.md) links recordings to the cached events; a link keeps a snapshot
of its event, so nothing here changes it.

## Who holds what

| | Holds | Does |
|---|---|---|
| Electron main (`electron/calendars.js`) | The address of each `url` calendar, encrypted with `safeStorage` in `app-state.json` (`calendarUrls: {id: base64}`) | Fetches the feed with `net.fetch` and sends it to the backend, or the reason it failed. Logs only the calendar's id and that reason |
| Backend (`CalendarService`) | The list of calendars (no address), the events, the time and error of the last refresh; the copy of a file in `calendars/<id>.ics` | Reads feeds, replaces a calendar's events, tells the UI (`calendars_changed`) |
| UI (Settings → Integrations) | Nothing of its own | Reads `GET /calendars`; adds, refreshes and removes through Electron (`window.electronAPI`), renames through the API |

The address is a secret (a private link gives the calendar to whoever has it), so it stays in the one
process that needs it. A calendar whose address Electron does not have (another profile, a keyring
that was reset, an address that no longer decrypts) gets the error "Address is missing, add the
calendar again"; an address of a calendar the backend no longer has is forgotten at the next refresh.
Adding an address where `safeStorage.isEncryptionAvailable()` is false is refused; Linux's
`basic_text` fallback is allowed ([Privacy](../privacy.md#calendars)).

## Fetching (Electron)

- `webcal://` and `webcals://` become `https://`; only `http` and `https` addresses are taken.
- One request at a time, 30 s timeout, at most 20 MB (by `Content-Length` and as it streams), a
  redirect only to another `http(s)` address. The reasons sent are `HTTP <status>`, `Could not
  connect`, `Timed out` and `Too large`, never the error of the network stack, which may quote the address.
- When: once the backend is up at start, every 15 minutes while the app runs (in the tray too), on
  Refresh, right after an address is added, and after Delete all data. Each refresh reads
  `GET /calendars` first; a calendar of a file is refreshed through `POST /calendars/{id}/refresh`.
- No calendar, no request.

## Reading a feed

`parse_feed(text, now, local_tz=None)` → `(name, events)`, pure:

- **Window.** Events that overlap `now − 60 days … now + 1 day`. A file's copy is read again on every
  refresh, so its window moves on as an address's does.
- **Recurrences** are expanded by `recurring-ical-events`: `RRULE`, `RDATE`, `EXDATE` and moved
  instances (`RECURRENCE-ID`). Each occurrence is a row; they share the `UID`.
- **Left out:** `STATUS:CANCELLED`, and all-day events (`DTSTART` a date without a time): no meeting
  a recording could be of.
- **Times** come out in UTC. A time with `TZID` keeps its instant, by its `VTIMEZONE` (Outlook's
  Windows zone names included) or by the zone's name. Floating times take the calendar's
  `X-WR-TIMEZONE` (Google), else the computer's own zone. An event without `DTEND` lasts its
  `DURATION`.
- **People:** `ORGANIZER` and every `ATTENDEE` as `{name, email}`: the `CN` parameter and the address
  without `mailto:`.
- **Name:** `X-WR-CALNAME`, `None` without one.
- A text that is no calendar (an error page, a cut download) raises `FeedError`.

## Changes

- `add(kind, name, feed)` — last in the list. A file is read first and a broken one adds nothing.
- `put_feed(id, feed)` — the events are replaced whole in one transaction, `refreshed_at` is now,
  `error` cleared, and a calendar without a name takes the feed's. A file's copy is replaced too. A
  broken feed keeps the events and sets the error.
- `fail(id, error)` — the events stay; the error (one line, at most 200 characters) is shown.
- `refresh(id)` — a file read again from its copy; a missing copy sets "The file of the calendar is
  missing, add it again".
- `remove(id)` — the calendar, its events and its copy.
- `clear_cache()` — Delete all data: every event goes, `refreshed_at` and `error` are cleared; the
  calendars, addresses and copies stay, and the UI asks Electron to refresh them right after.

Every change publishes `calendars_changed` ([AppEvents](AppEvents.md)).
