---
sidebar_position: 1
---

# Electron UI

A desktop window built with Electron. The main process (`electron/`) starts the backend and opens the window; the window shows the UI, a React and TypeScript app in `ui/`, a separate npm package built into `ui/dist`. The UI talks to the Python FastAPI server over HTTP and WebSocket.

---

## Running in dev mode

```bash
npm --prefix ui ci                  # once; needs Node.js 22.22.2+
npm run build:ui                    # build into ui/dist
npm start                           # Electron with the build
npm run dev:ui                      # Vite and Electron, hot reload (arguments go to Electron)
VITE_SONORUS_FIXTURES=1 npm run dev:ui  # the same on fixtures
npm --prefix ui run storybook       # http://localhost:6006
npm --prefix ui test                # Vitest
npm --prefix ui run typecheck
npm run test:e2e                    # the built app end to end, see Testing
```

`electron/backend.js` starts the FastAPI server before the window opens. If a server is already listening on port 8000, the spawn is skipped.

To start the backend by hand (e.g. for isolated API testing):
```bash
# Do NOT add --reload — watchfiles triggers on .py files in .models/ and kills downloads
.venv/bin/uvicorn app.api.main:app --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 5
```

Screens get their data through one client, on the backend or on fixtures: see [UI data](data.md). Where a run keeps its data, how to check a change on isolated data, when to restart Vite or Storybook and what the tests cannot show: see [Development](development.md). The base of every screen (tokens, font, icons, overlays, motion) is in [Foundations](foundations.md).

Every component lives in `ui/src/components/<Name>/` and has `<Name>.stories.tsx` with a story for each of its states. Storybook finds these files by itself and titles them by the folder, under Components; a component without one is simply absent from it, so a build test checks that the file exists. Other stories name their group in `title`: Foundations for tokens and the like, Screens for whole screens. The sidebar shows Foundations, Components and Screens in that order (`ui/.storybook/`). Whether the stories cover all states is checked by review.

The states of the Editor, such as a speaker being changed, text being edited or each step of a review, are stories of `Screens/Editor/Transcript` and `Screens/Editor/Inspector` in a 1200×800 frame, on fixtures ([Inspector](inspector.md#stories)).

---

## What the window loads

`electron/ui-entry.js` decides:

| Environment | Development | Packaged |
|---|---|---|
| — | `ui/dist/index.html` | `ui/dist/index.html` |
| `SONORUS_UI_DEV_URL` | that URL | `ui/dist/index.html` |

A missing build stops with an error dialog naming `npm run build:ui`. `npm run dev:ui` (`scripts/dev-ui.js`) starts Vite and sets `SONORUS_UI_DEV_URL` for Electron.

`ui/index.html` carries the CSP: requests and the WebSocket go to `http://localhost:8000` only, media comes from there or from `blob:` and never from `file:`, and no workers. Hot reload needs an inline script and the dev server's WebSocket: a plugin in `ui/vite.config.ts` adds `script-src 'self' 'unsafe-inline'` and `ws://localhost:5173` on the dev server only. A build test keeps the CSP of the source and of a build.

The dev server's origin is not one the backend accepts, so `npm run dev:ui` sets `SONORUS_DEV_UI_ORIGIN`. A backend started earlier without it, e.g. with `uvicorn`, refuses requests from the dev page.

---

## Window and Editor shell

The window has no system frame (`electron/window-chrome.js`). The system's window buttons stay and stand over the page, in the title bar's colours of the theme the window is in (`--color-bg-sunken` behind them, `--color-text-primary` for the symbols); the window's own background, seen before the page has drawn, is the same `--color-bg-sunken`. When the theme changes, by the setting or by the system, the main process hears `nativeTheme`'s `updated`: the window's background takes the new colour at once, and `overlayDimmer()` moves the strip to it in 250 ms on `--ease-standard`, as the page cross-fades; a modal opening meanwhile dims it on the way. Which side they are on depends on the system and the desktop, so `Titlebar` reads the free area from `env(titlebar-area-*)` and keeps its controls clear of it. The window is dragged by the free parts of the title bar: the strip has `-webkit-app-region: drag`, its buttons, the search field and the search panel that opens over it `no-drag`.

The system draws the strip of the window buttons over the page, so a modal's scrim does not reach it. While a modal is open, the window dims the strip itself to the colour of the page under the scrim (`--color-scrim` of the theme over `--color-bg-sunken`, and over `--color-text-primary` for the symbols), in 200 ms on the enter curve and back in 150 ms on the exit curve, as the scrim does. `Modal` holds the dim through `holdWindowDim()` in `ui/src/platform/window-dim.ts`, which sends `setWindowDimmed` of the preload only when the first modal opens and the last one closes, after the changes of one render: a window that takes over from another keeps the strip dimmed, and a preview does not dim it. With the change it sends the time of the next animation frame, when the scrim starts to move. In the main process `overlayDimmer()` of `electron/window-chrome.js` moves the colours with `setTitleBarOverlay` about every 16 ms, counting from that time rather than from when the message arrived (at most 50 ms back), so the strip keeps pace with the scrim; it starts from wherever the strip is, so closing halfway does not jump; a build test keeps its colours, durations and curves equal to the tokens. A page that loads again starts undimmed. macOS draws its own window buttons with no strip, so they stay as they are there.

`ui/src/screens/Editor/EditorScreen.tsx` lays out the window: `Titlebar`, `Sidebar`, and the transcript, inspector and player panels. The transcript panel shows `TranscriptPanel` ([Transcript](transcript.md)), the inspector `InspectorPanel` ([Inspector](inspector.md)) and the player panel `EditorPlayer` ([Player](player.md)); the screen holds the playback they follow. With no recording open the centre shows the empty state ([Home](home.md)). Back and Forward in the titlebar go through the recordings opened ([Home](home.md#back-and-forward)). The Speakers button of the titlebar opens the Speakers window ([Speakers](speakers.md)), the Settings button the Settings dialog ([Settings](settings.md)).

| Window width | Side panels |
|---|---|
| 1112 and more | Both; the centre takes what is left, at least 480 |
| Below 1112 | One. The sidebar stays and the inspector goes; opening either one hides the other |

The width is that of the screen, so a story can show any size. A panel the user closed stays closed when the window widens; one hidden for lack of room comes back. While the inspector is hidden, a button next to Settings opens it. Each of the inspector's two buttons goes as the panel moves, so focus from the keyboard on one goes on to the other: Close inspector hands it to Show inspector and back. After a click the focus is left alone. What is open is not remembered between runs. The rules are pure functions in `panels.ts`. A panel moves on its button and not when the window is resized: see [Motion](foundations.md#motion).

Each side panel is 300 wide until the user drags the gap between it and the centre (`PanelResizer`, with the mouse): Resize sidebar on the right of the sidebar, Resize inspector on the left of the right panel. The gap of a hidden panel is not there. The right panel can grow until the centre is at 480 beside the sidebar as it is; the sidebar until the centre is at 480 and the right panel, if it is shown, at 300, so a sidebar dragged wider takes the room of the centre first and then of the right panel. While the mouse moves, the widths change on the screen only; when it lets go, the dragged one is written to `sidebarWidth` or `inspectorWidth` in `settings.json`, and both are read before the first render, so the panels open at them. A drag the system cancels puts the panel back and writes nothing. A narrower window shrinks the right panel first, down to 300, then the sidebar, down to 300, to keep the centre at 480, and the rule of one side panel applies from there. Only the widths shown change: the saved ones stay, and the panels return to them when the window widens or the sidebar narrows again. Opening or closing the other panel changes the room a panel has in the same way; its width then moves with its column. The rules are `shownSidebarWidth()` and `shownInspectorWidth()` in `panels.ts`.

`Sidebar` shows the recordings in the sections Pinned, This week and Earlier, worked out on the client by `groupRecordings` in `recordings.ts` rather than taken from `section` of the API. Pinned holds the pinned recordings in their order; This week the others made since local midnight of the first day of the current calendar week, a recording without a date counting as today; Earlier all the rest. The first day of the week is the setting First day of week ([Settings](settings.md#general)), so on that day This week holds only today's recordings. A section with nothing in it is left out. The pinned ones and their order come from `pinned` of the list (`pinnedIdsOf()` in `ui/src/api/pins.ts`): a recording is pinned from the header of its transcript ([Transcript](transcript.md)) or from its menu ([below](#menu-of-a-recording)), goes on top of Pinned and leaves This week or Earlier; unpinned, it goes back to the section of its date. The story Screens / Editor / Board pins two of the fixtures (`pinned` of `createFixtureClient()`) to match the design. A recording the user has not opened yet shows a dot, labelled New (`opened` of the API). A speaker with no name shows as the unknown avatar in the row, not as the dot. A recording linked to a calendar event has no mark in its row; the event shows in the header of its transcript ([Transcript](transcript.md#calendar-event)). Rows show three avatars at most, with no count of the others. A title too long for the row is cut at its end with an ellipsis and shows whole in a tooltip, as does the title of a job and of the live recording ([A name cut to fit](foundations.md#a-name-cut-to-fit)); the dot and the avatars keep their room, so the row never runs past the panel. The list has no scrollbar: it would narrow the rows, and the fade at the bottom says there is more. The jobs of the transcription queue are rows among the recordings, paler (`placeJobs()`, [Transcription](transcribe.md#queue)): new files at the top of This week, which is there for them alone if it has no recordings, and a job over a finished recording in the recording's place, in its section. Above the list stands the live recording ([Live recording](live-recording.md)), in the `top` slot of `Sidebar`.

A section folds and unfolds by a click on its header, or Enter or Space on it: the header is a button (`SectionHeader` with `expanded` and `onExpandedChange`, `aria-expanded`) with a chevron before the title, turned to the right while folded. A folded section hides all its rows, the jobs of the queue in it too, the new files at the top of This week among them (the queue still shows in the titlebar, [Transcription](transcribe.md#queue)), and its header gives their number on the right; an unfolded one has no number. The rows open and close in a `Reveal` ([Motion](foundations.md#motion)), which is never wider than the panel even while it lets its content show past its edges at rest. The folded sections are kept by title in `collapsedSections` in `settings.json` ([Settings](#settings)), so they stay folded after a restart, and a section not shown for having nothing in it keeps its state. `Sidebar` takes them as `collapsed` and reports a click with `onCollapsedChange`; without it the headers do not fold. When the open recording becomes one in a folded section, from search, Back and Forward, a toast or the end of a live recording, `EditorScreen` unfolds the section once, as soon as the list has the recording: it does not fold it back or scroll to the row, and the section with the open recording can be folded again, the recording staying open.

### Order of Pinned

The recordings of Pinned stand in the order the user gives them. A pinned row is dragged with the mouse onto another pinned row, before or after it by the half the pointer is on (`dropPlace()` of `ui/src/reorder.ts`, shared with the [queue](transcribe.md#queue)); a line in the gap shows where it lands, and the dragged row is paler meanwhile. From the keyboard, Alt+Up and Alt+Down on a focused pinned row move it a step past the next pinned row; the row keeps the focus in its new place and carries the keys in `aria-keyshortcuts`. Only Pinned is a `reorderable` section of `Sidebar`, which reports a move as `onMove(id, targetId, place)`; rows of the other sections do not drag, and a row is never put into Pinned or taken out of it by dragging. A job over a pinned recording stands in its place ([Transcription](transcribe.md#queue)) and does not move: the arrows pass over it, and the recording keeps its place in the order. The drag carries its own type, `application/x-sonorus-recording`, so it is never taken for files dropped on the window. `EditorScreen` sends the whole order, every pinned recording once (`useReorderPinned()`: `PUT /transcripts/pinned/order`); it shows at once and goes back with a toast, Could not move, if the backend refuses it, as when a pinned recording was deleted meanwhile. A folded Pinned has no rows to move.

A row that changes place this way flies there instead of jumping: pinned, unpinned (from the menu or the [header](transcript.md)), dragged or moved with the arrows, and when a refused move goes back. It leaves from where it was seen and covers the way in 250 ms (`--duration-move` on `--ease-standard`, as far as a panel travels), over the rows it passes and on the sidebar's surface; the rows and section headers in between slide aside on the same curve, and a header that was not there, as Pinned for the first pinned recording, fades in (`--duration-slow`). Input does not wait: a row moved again on its way leaves from where it is. Only a change of a `reorderable` section is played, so a new recording, a job or a folding section take their places at once, and a header or row that goes leaves at once. `Sidebar` measures the rows (`data-flight`) as the page still shows the old order and plays the way in CSS (`flight.ts`, FLIP). With reduced motion nothing travels: the row that moved fades in at its new place.

### Selecting several recordings

The rows are selected as in a file manager, so the menu below can act on several recordings at once. A plain click opens the recording, and then it alone is selected. The open recording is current (`aria-current`); selected rows are pressed (`aria-pressed`) and have the fill of the open row. The open recording taken out of the selection keeps a lighter fill (`--color-fill-hover`), so it is still seen to be open.

| Input | What it does |
|---|---|
| Ctrl-click, ⌘-click on macOS | Adds the row to the selection, or takes it away. Opens nothing |
| Shift-click | Selects from the anchor to the row: the row clicked last, or moved to from the keyboard, else the open one. With Ctrl or ⌘ the range is added to the selection |
| Up and Down, Home and End on a row | Move the focus between the rows, across the sections. Enter opens the row in focus |
| Shift with Up or Down | Selects from the anchor to the row the focus moves to |
| Ctrl+A, ⌘+A on a row | Selects every recording |
| A plain click, a click beside the rows, Escape | Back to the open recording alone. With a selection, the first Escape only clears it and the next closes the recording ([Home](home.md#closing-with-escape)) |

The rows count in the order of the list, Pinned, This week and Earlier one after another; a section header is not a row, and the arrows, Home and End do not stop on it. The rows of a folded section are not in the order at all: the arrows pass over them, a range with Shift and Ctrl+A leave them out, and folding a section takes its rows out of the selection. The selection is not a step of Back and Forward, and it does not change what the editor shows: the open recording stays in the centre, the inspector and the player. It lasts until the open recording changes, and a recording gone from the list leaves it. The live recording is not a row of this list. The jobs of the queue are (`SidebarSlot`, a row given whole with its own buttons and menu), and the arrows, Home and End go through them.

The jobs are selected the same way, but among themselves: a selection holds recordings or jobs, never both, so the menu of the selection is one of its kind ([Transcription](transcribe.md#queue)). Each kind has its own order, the rows of that kind in the list. A range with Shift, by a click or the arrows, is of the anchor's kind and passes over the rows of the other between; Ctrl+A takes every row of the kind in focus. Ctrl or ⌘ with a click on a row of the other kind starts the selection over from that row, and a plain click on a job opens it, as before, leaving it alone selected. The open job is current, the selected ones pressed and filled, as recordings; folded sections, Escape, a click beside the rows and the open row changing do to jobs what they do to recordings, and a job gone from the queue (done or removed) leaves the selection. A click on a button of a selected job, such as its More, keeps the selection for its menu; on a button of another job, it clears it. A recording is in the list only once its job has saved it; while a job works on a finished recording, its row is the job's.

`Sidebar` keeps the anchor, by row key, and works out each change with the pure functions of `ui/src/components/Sidebar/multi-select.ts`, the same for ids of recordings and keys of jobs; it takes the open recording as `currentId`, the selection as `selectedIds` and reports a change with `onSelectionChange`, null for the open one alone. The rows of others marked `selectable` have their own three: `currentSlotKey`, `selectedSlotKeys` and `onSlotSelectionChange`; a selection of one kind is reported with null for the other. Such a row is a function of its state, `{ selected, menuFor }`: whether it is selected and the keys its menu is for. A click with Ctrl or Shift on its main button (the first button in it) is taken before it reaches the row, so the job does not open. `EditorScreen` holds both selections, one of them null at least. Without `onSelectionChange` a click with Ctrl or Shift opens as a plain one.

### Menu of a recording

A right click on a row, or the Menu key or Shift+F10 on a focused one, opens its menu (`ContextMenu`, [Foundations](foundations.md#menu)); it does not open the recording. On a selected row, with others selected, the menu is for all of them; on a row outside the selection it is for that row, and the selection goes back to the open recording. While the menu is open the row looks as under the pointer. There is no More button in the row: the avatars keep their place. `Sidebar` takes the items as `rowMenu`, called with the recordings the menu is for, in the order of the list, and the row being renamed as `renamingId`; `EditorScreen` puts in:

- **Rename.** For one recording only: with several it is there but not available. The title becomes a field in the row (`TitleField`, shared with the [transcript header](transcript.md)), with the text selected; the dot and the avatars stay. Enter and leaving the field save, Escape cancels, and the focus goes back to the row. As in the header the title is trimmed, and a blank or unchanged one is not sent; the new title shows at once in the list and in the header of the open recording, and goes back with a toast if the request fails.
- **Mark as unread**, or **Mark as read** when any of the recordings has the dot; then all of them are marked read. The dots change at once (`useSetOpened()`: `POST /transcripts/opened`, one request for all) and come back as they were, with one toast, if the request fails. On the open recording the dot stays until it is opened again: `useMarkOpened` asks once per opening, also for one that was opened before.
- **Pin**, or **Unpin** when all of the recordings are pinned; then all of them are unpinned. Pinned ones go on top of Pinned in the order of the list, one pinned already keeping its place. The list changes at once (`useSetPinned()`: `POST /transcripts/pinned`, one request for all) and goes back as it was, with one toast, if the request fails.
- **Transcribe again**, below a divider, for one recording or several. It opens the dialog of More in the header (`TranscribeAgain`, [Transcript](transcript.md#transcribe-again-identify-speakers)): for several its title is Transcribe 3 recordings again, the settings are the same for all of them and the line says the text and speakers of these recordings are replaced. The language picked goes for all of them; recordings in different languages want Auto-detect. One recording goes as from More; several go in one request (`POST /transcripts/transcribe-again`), queued in the order of the list or, when one cannot be (its audio is gone, it is in the queue already), none: the dialog stays open and says which. Once queued they are in the queue alone, as after More, and the open one among them is read only.
- **Identify speakers**, under Transcribe again, when none of the recordings has speakers and each has speech (`diarized` and `has_speech` in the list), as in More; in a group where one has speakers it is not there. It sends at once (`useIdentifySpeakersOf()`: one recording as from More, several in one request, `POST /transcripts/identify-speakers`, all or none). With the diarization model or the alignment model of a recording's language missing it sends nothing and a toast says which, for the alignment model with Download in Settings (`identifyMissingIn()`, by the `language` of the list); a refusal is a toast that names the recording.
- **Delete recording**, below a divider, or **Delete 3 recordings** for several. The same `DeleteRecordingDialog` as in the header: deleting the open recording does what it does there ([Home](home.md#which-recording-is-open)); deleting others leaves the open one. For several it asks once: Delete 3 recordings?, with their notes if any of them has some and that it cannot be undone, without listing their titles. They go in one request (`POST /transcripts/delete`), all or none, and one toast says how it went: Deleted 3 recordings., or the error with every recording still there. The selection goes with them.

---

## Starting the app

`electron/startup.js` puts the start in order, once Electron is ready (`main.js` gives it what it needs):

1. The window is made at once, before the backend and the GPU pack's check, so the frame of the app is on the screen within a moment. The page shows the [starting screen](home.md#while-the-app-starts) and makes no request to the backend.
2. `startBackend()` runs beside it (below); on Windows the colour of the taskbar is read meanwhile.
3. Once the backend answers, the promise behind `whenBackendReady()` resolves and the page loads its data: the recording opened last, or the empty state. Only then does main start what needs the backend itself: its queue events, the tray and the calendars.
4. A backend that does not start (it exits, the database refuses, another app's backend holds the port, 60 s pass) shows the same dialog as ever, `Sonorus — backend error` with the reason, and the app quits with its window. One that fails because the user quit meanwhile shows nothing.

The page waits for the signal rather than for port 8000 itself: a backend that answers there may be one main refuses to use (`backend-identity.js`), and the page must not show its data. Until the backend answers, closing the window asks the page nothing ([`onWindowClosing`](#ipc-bridge)): nothing on it can wait to be saved. The tray, the second start of the app and the Dock show the window as at any other time.

## Backend lifecycle

`electron/backend.js` manages the server process:

1. `checkHealth()` — polls `GET /health`. If already responding, skips spawn (`electron/backend-identity.js` decides whether that backend may be reused: see [Configuration](../../environment/configuration.md#sonorus_data_dir)).
2. Spawns `uvicorn` with the arguments in `electron/backend-args.json` (`electron/backend-process.js`; the Python tests start a real backend with the same ones) and the bundled interpreter (packaged: `resources/backend/python-dist`, which
   already contains every library — see [Packaging](../../distribution/packaging.md); dev: `.venv`) and env
   `SONORUS_DATA_DIR`, `SONORUS_VERSION`, `SONORUS_LIFELINE=stdin` (see [How the backend ends](#how-the-backend-ends)), and without `LOG_FILE`, even one inherited from the
   environment: its log reaches `sonorus.log` through its stderr (see [The app log](#the-app-log)); packaged
   builds also put the bundled `ffmpeg` first on `PATH`.
3. `waitForReady()` — polls `/health` every 50 ms (`READY_POLL_MS`) up to 60s and logs `[backend] ready in N ms`; the window, open since the start, then loads its data ([Starting the app](#starting-the-app)).
4. `stopBackend()` — on `will-quit`, stops the backend this app started and waits until it has ended (see below).

### How the backend ends

A backend that outlived its app would keep port 8000, its memory and, in an AppImage, the image's mount. Three things keep that from happening:

- **A bounded graceful shutdown.** On SIGTERM uvicorn first waits for open connections, and only then runs the app's shutdown (queue, live recording, models, the MCP endpoint). An MCP client may hold a stream open for as long as it runs (`subscriptions/listen`), and only the app's shutdown would close it. `--timeout-graceful-shutdown 5` ends the wait after 5 s: uvicorn drops what is still open and shuts the app down as usual. Start a backend by hand with the same flag.
- **Quitting waits.** `will-quit` is held (`event.preventDefault()`) while `stopBackend()` sends SIGTERM and waits for the process to exit; after 10 s (`QUIT_KILL_AFTER_MS`) it sends SIGKILL. The window is already gone, so the wait is not seen. Then `app.quit()` runs again and the app ends. A backend the app reused instead of starting (a development backend, see step 1) is left running.
- **A lifeline.** The backend's stdin is a pipe the main process holds and never writes to. With `SONORUS_LIFELINE=stdin`, `app/lifeline.py` reads it in a daemon thread; EOF means the app's process is gone, however it ended (a crash, SIGKILL), and the backend shuts down as on SIGTERM, exiting hard if that takes over 10 s. A backend started by hand does not read its stdin. The pipeline's child process has the same kind of lifeline to the backend ([PipelineProcess](../../services/PipelineProcess.md)).

Closing the window to the tray stops nothing: the backend runs on with the app, and so do the
refreshes of calendars: once the backend is ready at start, then every 15 minutes
(`electron/calendars.js`, [CalendarService](../../services/CalendarService.md)).

### The app log

`sonorus.log` in `userData` is the log to look at, or to send, on every OS. The main process is its only writer (`electron/log.js`):

- **Lines of the main process** go through `log(line)`, never `console.*` (a test checks it): `log('[tray] …')` writes `HH:MM:SS [tray] …`, the format of the backend's lines, and shows the line in the console too. The source in brackets is part of the line: `[backend]` for the start-up and the GPU pack, `[notifications]` for refusals of the system.
- **The backend's stderr**, when the main process started the backend: its own log (`HH:MM:SS [Service] …`, [Logging](../../environment/logging.md)), uvicorn's start-up lines and tracebacks, and whatever the pipeline or the ML libraries print. It goes in as it is, a whole line at a time; a line redrawn with `\r` (a progress bar) keeps its last state. It shows in the console as before, after `[backend] `. stdout — uvicorn's line per request — only goes to the console.
- **One writer**, because on Windows Python appends with a seek and a write, so lines of two writers could overwrite each other, and a file Python holds open cannot be renamed. A reused backend (dev, or one that outlived a crash of the app) writes nothing there: its stderr is not ours.
- **Rotation.** At start-up, in the first instance only and before the backend starts, a log over 5 MiB becomes `sonorus.log.1` (replacing the previous one) and a new one starts.
- **A log that cannot be written** (no access, a full disk) loses the line and nothing else; the next line tries again.

There is no first-run setup: every launch, packaged or dev, goes straight to the window.

---

## Tray and quitting

Closing the window does not quit Sonorus: the window is destroyed and the app keeps running in the tray, with its backend, so a live recording or a transcription goes on ([Live Recording](live-recording.md)). `electron/tray.js` holds the rules as pure functions; `main.js` wires them.

- **Tray.** On macOS a template image in the menu bar (`assets/trayTemplate.png`, see [Icons](../../distribution/packaging.md#icons)): black with the shape in alpha, so the menu bar tints it for its light or dark look. On Windows the same quill, white on a dark taskbar and black on a light one (`assets/trayOnDark.ico`, `assets/trayOnLight.ico`): the colour follows the Windows mode, not the mode of the apps or the theme set in Sonorus. `electron/taskbar-theme.js` reads it from the registry (`SystemUsesLightTheme`, by `reg query`; dark when it cannot be read) before the tray is made and again 0.3 s after a `WM_SETTINGCHANGE` or `nativeTheme`'s `updated`. The message comes to a window that is never shown (`BaseWindow`), so the icon changes with the main window closed too. `nativeTheme.shouldUseDarkColorsForSystemIntegratedUI` is not used: until the first theme update it gives the theme of the apps, and the Windows mode changed alone sends no update. On Linux nothing tells the colour of the panel, so one white quill in a dark outline that shows on any (`assets/trayLinux.png`). Tooltip Sonorus, menu Open Sonorus, the recording item and the sources of a recording (below) and Quit Sonorus. Open Sonorus, a click on the icon (Windows, KDE; on GNOME a click opens the menu) and, on macOS, a click on the Dock icon open the window again, or bring it to the front. A new window opens as at start-up: the recording opened last, and a recording in progress from the queue snapshot.
- **Is there a tray.** Windows and macOS always have one. On Linux the icon goes to the StatusNotifierItem host (KDE, GNOME with the AppIndicator extension, most others) and Electron says nothing when there is none, so at start-up the main process asks the session bus whether `org.kde.StatusNotifierWatcher` has an owner (`gdbus call … NameHasOwner`). No owner, or no `gdbus`: no tray, and closing the window quits as before.
- **Recording from the tray.** Between Open Sonorus and Quit Sonorus the menu has a recording item. It follows the phase of the recording in the snapshots of `WS /ws/queue`: New recording with none, Starting recording… (off), Stop recording while live, Saving recording… (off). While the connection is lost, until the first snapshot, and for a phase the menu does not know, it is New recording, off. While there is a recording, items for its microphone and system audio follow it, between separators: Mute or Unmute, live only, and these send `PATCH /audio/recording/sources/{kind}` from the main process themselves ([Live Recording](live-recording.md#starting-and-stopping-from-the-tray)). The menu is built again only when the phase or a source's `on` or `available` changes (`trayState()`, `sameTrayState()`): a menu set again while it is open may close on some systems. New recording and Stop recording do not record or stop by themselves: each brings the window to the front, making it again if it was closed to the tray, with an intent ([`takeWindowIntent()`](#ipc-bridge)) for the New recording dialog or the Stop recording? question ([Live Recording](live-recording.md#starting-and-stopping-from-the-tray)).
- **Close button.** `close` of the window first asks the page to save what waits ([`onWindowClosing()`](#ipc-bridge)), then reads `closeToTray` from `settings.json` (on unless `false`): with a tray and the setting on, the window is destroyed; otherwise the app quits, by the same way as Quit Sonorus. The first close to the tray shows a system notification, "Sonorus is still running. Quit it from the tray icon.", once: `trayHintShown` in `app-state.json` in `userData`, a file of the main process (`electron/app-state.js`, which also keeps `micApps`, `notificationRefusal` and the encrypted addresses of calendars, `calendarUrls`), as `settings.json` is rewritten whole by the renderer. It is remembered only when the system shows it (the notification's `show` event): refused, or with no notifications on the system, it comes again on the next close to the tray. It is a notification too: with Show notifications off (`notifications: false`) it does not show.
- **Finished and failed transcriptions.** The main process hears `job_done` and `job_failed` over `WS /ws/queue` (`electron/backend-events.js`) and passes them to `createJobNotices()` (`electron/job-notices.js`), so the user hears of a long queue with the window closed to the tray. Only while the window is not in front (`windowAway()`: no window, or one hidden, minimized or not focused); in front, its toast says it ([Transcription → Finished and failed jobs](transcribe.md#finished-and-failed-jobs)). Not with Show notifications or When a transcription is ready or fails off (`notifications`, `notifyTranscriptions` in `settings.json`; a file without the key has it on). A finished one: "Standup" is ready, "Click to open."; a failed one, a missing alignment model too: Transcription failed: "Standup", "Click to see what went wrong.", without the error, which can be long and is in the queue. Another of the same kind within 10 s of the one before replaces it (`close()` of the notifier) with one that counts them, "3 transcriptions are ready" or "3 transcriptions failed"; ready and failed do not mix, and the window coming to the front starts anew. A click brings the window to the front, making it again if needed, with an intent ([`takeWindowIntent()`](#ipc-bridge)): the recording (for a summary, the last one), the failed job (for a summary, the first one; a job over a recording opens the recording), or the Alignment model dialog of the model the job lacked. `EditorScreen` acts on it once the list of recordings or the queue has loaded, and only if the recording is still listed, the job still queued, or a job still waits for that model: else only the window comes up. No buttons on any system; Windows needs the AppUserModelID, macOS its permission, as for [the notifications of a call](live-recording.md#calls-starting-and-ending).
- **Notifications the system refuses.** Every notification of the main process goes through `createNotifier()` (`electron/notifications.js`). When the system does not show one — `failed` on macOS (an app it does not allow to notify) and Windows (notifications off for the app), or `Notification.isSupported()` false — the main process logs `[notifications] "<title>" not shown: <error>` and keeps the refusal, `{title, error}`, as `notificationRefusal` in `app-state.json`, for Settings → Notifications; the next notification the system shows clears it. Linux has no `failed` event: a refusal there is not seen.
- **Quitting.** Quit Sonorus, Cmd+Q, the close button without a tray and any other `app.quit()` go through `requestQuit()`, which reads `GET /queue`. Nothing running, or no backend answering: it quits. A live recording: a system dialog, "Recording is in progress. Stop it and quit?" — Stop and quit sends `POST /audio/recording/stop` and waits, up to 30 s, until the snapshot has no recording, so the recording is saved and queued first. A running transcription: "Transcription will be interrupted. Quit?"; the job goes back to waiting when the backend starts again. Cancel leaves everything as it was. Before it quits, the page is asked to save what waits, as before closing the window. Then `will-quit` stops the backend and waits for it to end ([How the backend ends](#how-the-backend-ends)).
- **One app.** `app.requestSingleInstanceLock()` before the backend starts: a second launch with the same data dir quits at once, and the running app opens its window (`second-instance`). Dev and packaged apps have their own data dirs, so each has its own lock.

---

## File structure

```
electron/
  main.js              — BrowserWindow, IPC handlers, backend lifecycle orchestration
  startup.js           — The order of the start: the window first, the backend beside it, the rest once it answers
  backend.js           — Backend process spawn, health check, restart
  backend-identity.js  — Dev and packaged data dirs; whether a running backend may be reused
  log.js               — The app log, sonorus.log: lines of the main process, the backend's stderr, rotation
  dialog-folder.js     — Folder the file dialog opens in (last picked file, dialog-state.json)
  export-file.js       — Export of a transcript or its audio: the save dialog for one format, the file
  tray.js              — Close to the tray, the tray menu, what to ask before quitting
  backend-events.js    — WS /ws/queue in the main process, for the notifications of a call or a transcription
  recording-prompts.js — A call that seems to start or end: notification, stop or nothing
  notifications.js     — Shows notifications; logs and keeps the ones the system refuses
  job-notices.js       — Finished and failed transcriptions: when to notify, the summary of several
  gpu-pack.js          — The GPU pack: applying downloads and removals, its check at start
  ui-entry.js          — What the window loads: the build or the dev server
  taskbar-theme.js     — The colour of the Windows taskbar, for the tray icon
  window-chrome.js     — Frameless window, window buttons and their dimming
  window-closing.js    — Asks the page to save what waits before the window goes or the app quits
  ipc-sender.js        — Who may call main over IPC: only the window's own page
  links.js             — Links of a note: which addresses open outside the app
  calendars.js         — Calendars of an address: the encrypted addresses, fetching their feeds, refreshes
  preload.js           — contextBridge: exposes electronAPI.*
  assets/
    icon.png           — app icon master for Windows and Linux, 1024×1024 (see Packaging → Icons)
    icon-macos.png     — app icon master for macOS, 1024×1024
    logo.png           — transparent quill, source of the app icon masters
    trayTemplate.png   — macOS menu bar icon, 18×18 and @2x 36×36 (template image)
    trayOnDark.ico     — Windows tray icon for a dark taskbar, white, 16 to 48 px
    trayOnLight.ico    — Windows tray icon for a light taskbar, black, 16 to 48 px
    trayLinux.png      — Linux tray icon, white with a dark outline, 44×44
ui/
  index.html           — the page and its CSP
  src/main.tsx         — entry: theme, saved scale, providers, App
  src/App.tsx          — the window: Editor screen, toasts, queue and recording providers
  src/screens/         — Editor, Home, Queue, Settings, Speakers
  src/components/      — one folder per component, with its stories
  src/api/             — the API client, its generated types and fixtures
  src/platform/        — the preload bridge, settings.json, window dimming, theme
  src/media/           — playback of the recording, clips and voice samples
  src/transcribe/      — models, default model, downloads, languages
  src/recording/       — live recording
  src/styles/          — tokens, motion, shared styles
  src/assets/          — font and icons
  dist/                — the build Electron loads (npm run build:ui)
```

---

## IPC bridge

`preload.js` exposes the following via `contextBridge` as `window.electronAPI`; `ui/src/platform/electron-api.ts` holds its type, and a build test keeps the two in step:

| Method | Description |
|---|---|
| `whenBackendReady()` | Resolves once the backend the app started answers (`backend-ready`, [Starting the app](#starting-the-app)); never while it fails to start. The page reaches the backend only after it (`ui/src/platform/backend-ready.ts`) |
| `openFiles()` | Native file-open dialog (audio/video filter, several files); resolves to the picked paths, `[]` when cancelled. Opens in the folder of the last picked file, also after a restart (`dialog-folder.js`, `dialog-state.json` in `userData`; a missing folder → the OS decides). Electron 43+ no longer leaves this to the OS |
| `getFilePath(file)` | Resolve a dropped `File` object to a filesystem path |
| `readSettings()` | Read `settings.json` from `app.getPath('userData')` |
| `writeSettings(data)` | Write `settings.json` to `app.getPath('userData')` |
| `setZoom(factor)` | Call `webContents.setZoomFactor(factor)` |
| `setTheme(source)` | Set `nativeTheme.themeSource` to `system`, `light` or `dark` (see [Settings](#settings)) |
| `writeClipboard(text)` | Write text to the system clipboard |
| `saveExport(request)` | Export of a transcript: the save dialog for one format, then the text into the file picked there (`export-file.js`). Takes the title, the format and the text, never a path. Resolves to `saved`, `canceled` or `failed` with a message. See [Transcript](transcript.md#export) |
| `saveAudioExport(request, onWriting)` | Export of a recording's audio: the save dialog for mp3, then the mp3 the backend makes into the file picked there (`export-file.js`). Takes the title and the recording's id, never a path; `onWriting` is called once the dialog closed and the file is on its way. Resolves as `saveExport`. See [Transcript](transcript.md#export) |
| `restartBackend()` | Restart the backend to apply a GPU download or removal (asked once `POST /gpu/restart` says `ready`); resolves when the new backend is up. See [GPU acceleration](./gpu-acceleration.md) |
| `showModelsFolder()` | Open the models folder in the file manager (Settings → Models). Takes no path: main asks the backend (`GET /models/folder`, `models-folder.js`) and opens that folder with `shell.openPath`, so the window cannot open anything else. Main opens only an absolute path to an existing folder named `.models`: `shell.openPath` runs a file with its default application, so not even what answers on the port can have it open anything else. Resolves to `''` once opened, else why not: the backend does not answer, the folder does not exist yet, the path is not a models folder, or the error of `shell.openPath` |
| `openLink(address)` | Ctrl/⌘+click on a link of a note: opens it with `shell.openExternal`, only `http`, `https` and `mailto` (`links.js`); resolves to `false` for anything else. See [Notes](notes.md#the-editor) |
| `openThirdPartyComponents()` | Third-party components in Settings: opens the documentation page of the authors and licences of what the app ships with `shell.openExternal`; its address is `THIRD_PARTY_COMPONENTS_URL` in `links.js`, never in the UI. See [Settings](settings.md#opening) |
| `canOpenPrivacySettings(kind)`, `openPrivacySettings(kind)` | Open System Settings in a toast about a capture permission: opens the page of the system's settings where it is given with `shell.openExternal`. The page names only the kind, `microphone` or `system-audio`; the addresses are in `privacy-settings.js` (macOS: Privacy & Security → Microphone, or Screen & System Audio Recording; Windows: Privacy & security → Microphone; none on Linux, and none for system audio on Windows, which needs no permission). `canOpenPrivacySettings` says whether this OS has the page, `openPrivacySettings` resolves to `false` where it has none. See [Live recording](live-recording.md#permissions) |
| `onWindowClosing(callback)` | Before the window is closed to the tray or the app quits, main sends `window-closing` and waits, up to 1.5 s, until the callback's promise settles (`window-closing.js`): the page saves what still waits, such as a note. Not before the backend first answered: there is nothing to save then. Returns what stops listening. See [Notes](notes.md#saving) |
| `setWindowDimmed(dimmed, startedAt)` | Dim or undim the strip of the window buttons with a modal's scrim (see [Window and Editor shell](#window-and-editor-shell)) |
| `getPlatform()` | Returns `process.platform` (`'win32'`, `'darwin'`, `'linux'`) |
| `getAppVersion()` | Returns `app.getVersion()` — the `version` field of `package.json` |
| `getTrayAvailable()` | Whether the system has a tray to keep the app in when its window closes (see [Tray and quitting](#tray-and-quitting)) |
| `takeWindowIntent()` | What a click on a notification or the tray menu asked for, once; `null` when none waits. A call: `{dialog: 'new-recording', app}` or `{dialog: 'stop-recording'}` (see [Live Recording → Calls](live-recording.md#calls-starting-and-ending)); a transcription: `{open: 'recording', transcriptId}`, `{open: 'job', jobId}` or `{open: 'alignment-model', language}` (see [Tray and quitting](#tray-and-quitting)). Only the window's own page gets it, like every call (see [Who may call](#who-may-call)) |
| `onWindowIntent(callback)` | Calls back when an intent waits for the window already open; returns what stops listening |
| `addCalendarUrl(address, name)` | Add a calendar by its address (Settings → Integrations). Main normalizes it (`webcal` → `https`, only `http` and `https`), refuses it without `safeStorage` encryption, adds the calendar (`POST /calendars`), keeps the address encrypted in `app-state.json` and fetches it at once. Resolves to `{calendar}` (its first fetch may have failed: see its `error`) or `{error}`. The address never reaches the backend or the log ([CalendarService](../../services/CalendarService.md)) |
| `addCalendarFile()` | The open dialog for an `.ics` file, then `POST /calendars` with its text. `{calendar}`, `{error}` for a file that is no calendar or over 20 MB, `{canceled: true}` |
| `replaceCalendarFile(id)` | The open dialog again, for a calendar of a file: `PUT /calendars/{id}/feed` with the new text, which replaces its copy |
| `refreshCalendars(id?)` | Refresh one calendar, or every one: addresses fetched by main, files read again by the backend; one at a time, after a refresh already running. Resolves when done |
| `removeCalendar(id)` | `DELETE /calendars/{id}` and the address forgotten |
| `getMicApps()` | The apps that held a microphone long enough to suggest a recording, `{id, name}`, from `micApps` in `app-state.json` |
| `getNotificationRefusal()` | The last notification the system did not show, `{title, error}`, from `notificationRefusal` in `app-state.json`; `null` once one shows again (see [Tray and quitting](#tray-and-quitting)) |
| `onNotificationRefusal(callback)` | Calls back when that changes; returns what stops listening |

### Who may call

Main answers only the window's own page. Every handler is registered through `guardIpc()` in `ipc-sender.js`, never with `ipcMain.handle` or `ipcMain.on` directly, and the answer to `window-closing` goes through the same check. A message counts as the page's when all three hold:

- it comes from the `webContents` of the main window;
- from its main frame, not from a frame inside the page;
- that frame shows the UI the window loads (`ui-entry.js`): the built `ui/dist/index.html`, with any hash or query and a Windows drive letter in either case, or in development any address of the dev server's origin (`SONORUS_UI_DEV_URL`).

Anything else is refused before the handler runs: `invoke` rejects with an error, a message sent with `send` is dropped, and `sonorus.log` gets a line with the channel and the address of the sender. The page itself never meets a refusal. A test of the main process loads `main.js` against a stand-in `electron`, checks that main answers exactly the channels `preload.js` uses, and that every one of them refuses a stranger (`tests/electron/ipc-sender.test.js`).

---

## Settings

Settings are stored in `app.getPath('userData')/settings.json` — `sonorus` in the OS app data folder for the installed app, `sonorus-dev` in dev mode, or the `--user-data-dir` given (see [Configuration](../../environment/configuration.md#sonorus_data_dir)). The main process reads `theme` from it before the window exists, and sets `nativeTheme.themeSource`, so the window opens in the saved theme; anything but `system`, `light` or `dark` counts as `system`. The start mode of the queue is not here: the backend stores it (`PUT /queue/settings`). Besides what the Settings dialog changes, the file keeps what the user did to the window: the widths of the side panels (`sidebarWidth`, `inspectorWidth`), the note in the centre (`notesInCentre`) and the folded sections of the sidebar (`collapsedSections`, titles; anything but a list of them counts as none).

Default values are `DEFAULT_SETTINGS` in `main.js` (used when `settings.json` is missing) and the same `DEFAULT_SETTINGS` in `ui/src/platform/settings.ts`, which fill in what a file lacks; a build test compares them. A file written by an older version may hold fields no longer used (`recordingUseMic`, `recordingDiarize`, `recordingSaveAudio`); they are read and written along and change nothing.

The UI reads and writes the file only through `settingsStore()` in `ui/src/platform/settings.ts`. `patch(change)` shows the change at once and queues the write: each write reads the file again and puts only its change on top, one after another, so that no field is lost to a second writer. `useSettings()` re-renders on every change. The saved `scale` applies with `setZoom` on start (`applySavedScale()` in `main.tsx`). Without Electron, in Storybook and tests, the settings start from the defaults and stay in memory. The Settings dialog and what each section changes: [Settings](settings.md).

---

## Dropping files on Linux

Drops need the window to run as a native Wayland app in a Wayland session (Electron 38+ default). Under XWayland a file dragged from a Wayland file manager arrives with an empty `dataTransfer` (no `Files`, no paths), so nothing could be imported. What a drop does: [Home](home.md).

---

## Security

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
- Only `electronAPI.*` methods are exposed to the page
- The CSP of `ui/index.html` (see [What the window loads](#what-the-window-loads))
- CORS in FastAPI is restricted to `null`, `127.0.0.1`, `localhost`, plus `SONORUS_DEV_UI_ORIGIN` in development
- Media permissions granted only for `permission === 'media'` (microphone)
- `will-navigate` is cancelled for the main window: the page never navigates itself, so a file dropped outside a drop zone does not replace the app
- Spell checking off (`spellcheck: false`, session spell checker disabled with no languages): Chromium downloads no dictionaries from Google — see [Privacy](../../privacy.md)
