---
sidebar_position: 11
---

# Settings

Settings in the UI (`ui/src/screens/Settings/`) are one large modal with the sections in a column at its side. They apply as they change: there is nothing to save, and the window only closes. What they change lives in Electron's `settings.json` ([Electron overview](overview.md#settings)), except the start mode of the queue and the switch of the MCP server, which the backend keeps.

## Opening

`SettingsProvider`, around the screens in `App`, holds the one Settings window of the app. `useSettingsDialog().open(section?)` opens it on a section, the first one by default. It opens from:

- the Settings button of the titlebar;
- Settings in the line of the empty state ([Home](home.md#without-recordings));
- Download in Settings and Open Settings in the New transcription dialog, which opens Settings over it and is back with its files when Settings close ([Home](home.md#new-recording-dialog)), and Open Settings in the failed state of the Alignment model dialog ([Transcription](transcribe.md)), which closes that dialog first.

Without a provider, as for a screen alone in a story or a test, `open` does nothing.

`SettingsDialog` is `Modal size="large" scrim="auto"`: over another window its scrim is clear, alone it dims. It has `Tabs orientation="vertical"`: a search over the sections, marked with `markNotImplemented()` until settings can be found by name, a `NavTab` per section, the version line under them (`formatAppVersion` of `getAppVersion(), with Third-party components under it, which asks main to open the page of [Third-party components](../../third-party-components.md) in the browser (`openThirdPartyComponents()` of the bridge, the address in `electron/links.js`): the attribution the licence of the bundled diarization model asks for`: "Sonorus 0.3.0", "Sonorus" alone without a version) and the panel of the section next to them. Opening puts the focus on the selected section in the column, not on the first control of its panel. The window keeps one height (`--size-settings-height`) whatever the section, down to what a small window leaves; the panel scrolls.

## General

- **Transcription language**, `transcribeLang`, the default of new transcriptions; Detect automatically is `auto`. A language whose alignment model is not downloaded gets a notice under the row with Download and the model's size; while it downloads, the percentage and Cancel. The download is the one of the app ([Transcription](transcribe.md#downloads)): it goes on when Settings close. A saved language that is not in the list, such as one an older version offered, is still shown, by the name of its alignment model.
- **Start transcription**, Automatically or Manually. The backend keeps it with the queue (`PUT /queue/settings`), not in `settings.json`; the field shows the value of the queue snapshot and is off until the queue has answered.
- **Handle format**, in its own Speakers card: how a new speaker's handle is made from the name, shown by example: `@olivia.brown`, `@o.brown` or `@olivia.b`. The backend keeps it (`PUT /speakers/handle-format`), as it makes the handles; handles already given stay ([Speaker handles](../../api/endpoints.md#speaker-handles)).
- **First day of week**, `firstDayOfWeek`, in its own Dates card: Automatic (`auto`), Monday, Sunday or Saturday; Automatic at first. Automatic takes the day of the system's locale (`firstDayOfWeek()`, Monday when it says nothing) and names it, as in Automatic (Sunday). This week in the sidebar starts on it ([Window and Editor shell](overview.md#window-and-editor-shell)), and so do the calendars of the Date filter of search ([Search](search.md)) and of the day of the event picker ([Transcript](transcript.md#calendar-event)); a change regroups the list and turns the calendars at once (`useFirstDayOfWeek()`).
- **Keep running in the tray when the window is closed**, `closeToTray`, in its own Window card, a `Toggle`; on at first. Off, the close button quits Sonorus. The main process reads it when the window closes ([Tray and quitting](overview.md#tray-and-quitting)). Without a tray (`getTrayAvailable()` is false) the switch is off and disabled, and the hint says "The system has no tray: closing the window quits Sonorus."

## Appearance

- **Theme**, System, Light or Dark; System at first. The window cross-fades to a choice at once, frame and window buttons too: the UI calls `setTheme` of the bridge, which sets `nativeTheme.themeSource`, and saves `theme`. The main process applies the saved theme before the window opens, so it never starts in the other one. System follows the OS as it changes. How the page follows it: [Theme](foundations.md#theme).
- **App language** is marked with `markNotImplemented()`: the interface has one language.
- **Interface scale**, 50 to 200% in steps of 5, with marks at 50, 100, 150 and 200%. The slider follows the pointer; when it lets go, or a key is released, the window zooms (`setZoom`) and `scale` is saved. The UI applies the saved scale on start.

## Models

The Whisper models and the diarization model, each in its card, as `ModelRow` rows from `GET /models`: name, size and speed; the row of the default Whisper model is tinted, with Default under its name. The buttons say the state; there is no status in words next to them. While new jobs cannot start, a hint over the cards says why: no Whisper model, or, in a broken installation, no diarization model, with reinstalling as the way out. The diarization model comes with Sonorus, as its card says: its row (`bundled` in `GET /models`) shows Built in under its name and has no Download, Use or delete, whatever its state.

- **Download** starts the download of the app (`useModelDownloads()`); the row shows the percentage and Cancel, also after Settings were closed and opened again. Once the model is installed the catalog is read again, and a first Whisper model becomes the default ([Transcription](transcribe.md#the-default-model)).
- **Failed.** A download that failed says so in its row, "Download failed." and why in words of the interface (`failure(id)`, [Transcription](transcribe.md#downloads)), with Retry, which starts it anew. No connection says to check it; anything else says the download did not finish. There is no toast: the row is where the model is. The Alignment model dialog of the queue says the same in one line, except for a download that only did not finish, where it keeps its own words pointing to Settings.
- **Use**, or a click on the row of an installed Whisper model, makes it the default (`selectTranscribeModel`).
- **Delete**, on an installed Whisper or alignment model (`ui/src/transcribe/model-delete.ts`). A Whisper model is needed only by its own jobs, an alignment model the jobs in its language. A model no waiting or failed job needs is deleted at once (`DELETE /models/{id}`). One that some need asks first, "2 jobs in the queue use Whisper Small. Delete anyway?". One the running transcription needs cannot be deleted: the button is off with the reason in a tooltip, and the backend answers 409 anyway; any refusal of the backend is said in a toast and the model stays. After a delete the catalog is read again, so the default moves on with its toast; when the alignment model of the default language goes, the language becomes Detect automatically, with a toast.
- **Models folder.** The description of the Transcription card ends in a line of its own (`ModelsFolderLine`): "Every downloaded model is kept in the .models folder." The folder is the real one of this installation, from `GET /models/folder`: `.models` in the data directory of the backend, which holds every model, the alignment models of Languages too. The line names it by the last part of the path (`folderName`); the whole path is in the tooltip of the name. The name is a link that opens the folder in the file manager: it calls `showModelsFolder()` of the bridge, which passes no path, and the main process asks the backend for the folder and opens it ([IPC bridge](overview.md#ipc-bridge)); a folder that does not open is said in a toast with the reason. Before the first download the folder does not exist: the line says the models will be kept there, and the name is text that takes focus, so the keyboard reaches its tooltip too. The folder is asked again with the catalog, after a download or a delete (`queryKeys.modelsFolder` is under `queryKeys.models`).

**Live transcription**, a card after Transcription, turns on text while a recording runs ([Live recording](live-recording.md#the-recordings-page)): Text while recording, a switch off by default (`liveTranscription`), and the Whisper model of the light pass (`liveTranscriptionModel`, Base by default; any Whisper model of the catalog, the size of those not downloaded after their name), off while the switch is. On, with its model not downloaded, the row says so with Download (and the percentage and Cancel while it downloads), through the same downloads as the rows above. The setting is read when a recording starts.

While `GET /models` has not answered the section says Checking models…, and that the transcription service does not answer when it fails.

## Languages

The alignment models of the catalog (`ALIGNMENT_MODELS`), in its order, with the English name of the language and the size from `GET /models`, Download, Cancel and the failed state as in Models. Over them the card asks for a model for each language transcribed: every language needs one, English included. Under that the card names the models folder, as the Transcription card does in Models. The section is `alignment` in code, as in the links that open it.

## GPU

GPU acceleration of the packaged app, after Languages; on macOS there is no section, as the backend has nothing to offer there (`getPlatform()`, or `GET /gpu` saying `unsupported_platform`). `ui/src/settings/gpu.ts` holds one store per API client (`useGpu()`): `GET /gpu`, the CUDA download over `WS /ws/gpu/{job_id}` with its download and install phases, Cancel, Remove, and the restart of the backend that applies either ([GPU acceleration](gpu-acceleration.md)). It belongs to the app: closing Settings stops neither a download nor a restart. The status is asked when the section opens.

`gpuSectionView(status, ui)` says what the card shows: a medium badge (Development build, Not installed, Downloading, Installing, Waiting to apply, Removing, Restarting, Restart failed, On, Off, GPU check failed, Update needed, or why the GPU does not qualify), the card and driver, the device of the next transcription, the detail, the Use GPU switch, the progress, and the buttons. A download is offered only while the GPU qualifies; an installed pack can always be removed. While the app restarts the backend for the change, the toast that the backend is not responding stays away. The toasts after a restart say that GPU acceleration is on, the check failed, or it was removed. A restart that fails is said once in a toast and not tried again by itself, also not when Settings open again: the badge says Restart failed, with Try again, which asks the backend again and restarts it. The change also applies at the next start of the app: the main process applies it before every start of the backend ([GPU acceleration](gpu-acceleration.md#applying-a-download-or-a-removal)).

## Audio devices

The devices a new recording starts with, in one card, Live recording: Microphone, the default one or one the backend can record (`GET /audio/capture/inputs`), and System audio source, from `GET /audio/capture/sources`. They are `recordingMicDevice` (null for the default microphone) and `recordingSystemDevice` of the settings file, the values New recording saves when it starts a recording ([Home](home.md#new-recording-dialog)), so the two always show the same. A device that is gone shows the first one in its place. Where no system audio can be captured, its field says Not available and is off. There is no Include microphone switch: New recording turns the microphone on and off.

## Notifications

The notifications of the main process, in three cards ([Overview → Tray and quitting](overview.md#tray-and-quitting), [Live Recording → Calls](live-recording.md#calls-starting-and-ending)). Show notifications (`notifications`) turns all of them off, the tray notice and the error of a source muted or unmuted from the tray ([Live Recording](live-recording.md#starting-and-stopping-from-the-tray)) included; the rest of the section is off with it. When the system did not show the last notification (`getNotificationRefusal()`, see [Overview → Tray and quitting](overview.md#tray-and-quitting)), a note under the switch says so with the system's error: on macOS where System Settings allows notifications for Sonorus, on Windows where Windows Settings turns them on. It follows the main process while Settings is open and goes once a notification shows.

Transcriptions: **When a transcription is ready or fails** (`notifyTranscriptions`, on by default), a notification while the Sonorus window is not in front; a click opens the recording, or the job that failed.

Calls:

- **Suggest recording when a call seems to start** (`promptStart`): a notification when another app has used a microphone for 15 seconds. Where the system cannot tell (`GET /audio/mic-watch` says `available: false`: Windows or macOS without the capture helper) it is marked not available yet; on Linux without `pactl` the hint says to install it. Where it cannot name the app (`names: false`, macOS before 14.2) the hint says so, and the hint of When a call seems to end leaves out the apps letting go.
- **Calls in** (`promptStartApps`): Any app, or Selected apps — then a switch for each app that has used a microphone (`getMicApps()`), and for a picked app no longer listed, by its id. Picked apps are `promptStartSelected`.
- **When a call seems to end** (`promptEnd`): Suggest stopping, Stop recording automatically, or Do nothing.

## Integrations

The [MCP server](../../api/mcp.md) of the backend, in two cards, and the calendars:

- **MCP server**: the switch, Let AI agents use Sonorus, from `GET /integrations/mcp` (`useMcpEnabled`) and written with `PUT` (`useSetMcpEnabled`); off until it is turned on. Its hint says what an agent reads and that it may send it to its provider, and that the server works while Sonorus runs, also in the tray. The switch shows the value being written until the backend answers; a refusal puts it back and says so in a toast, "Could not turn on the MCP server: …". Until the first answer it is disabled.
- **Connect Claude Code**, only while the server is on, opening and closing with `Reveal`: Address (`http://127.0.0.1:8000/mcp`) and Command (`claude mcp add --transport http --scope user sonorus http://127.0.0.1:8000/mcp`), each with a Copy button that writes it through the main process and says "Copied" in a toast. While the server is off there is nothing to copy: a command copied then would not connect.

The switch is a setting of the backend, not of `settings.json`, so it holds for a backend started by hand too.

- **Calendars**: the calendars the user added, for recordings to be linked to their meetings ([CalendarService](../../services/CalendarService.md)). Its description says that without a calendar Sonorus reads none; with none, "No calendars yet." The list is `GET /calendars` (`useCalendars`), read again on `calendars_changed` from `WS /ws/events` and after a reconnection. Each is a `CalendarRow`: a link icon for an address and a file icon for a file, the name (`Calendar` while it has none), how many events and when it was last updated ("Updated 5 min ago", moving on while Settings is open; "Not updated yet" before the first feed) and, when the last refresh failed, "Could not update: …" with the reason with the events of the one before still counted. Refresh (busy until main is done) and a menu with Rename (a dialog, `PATCH /calendars/{id}`), Replace file for a calendar of a file, and Remove (asks first: its events go, the calendar itself is not changed). Under the list, **Add calendar URL** opens a dialog with the address, where to find the private iCal address in Google Calendar and Outlook, and an optional name; main refuses an address that is not `http`, `https` or `webcal`, or that it cannot encrypt, and the reason stays in the dialog. **Add .ics file** opens the system's file dialog; a file that is no calendar is said in a toast. Adding, refreshing, replacing and removing go through `window.electronAPI` ([IPC bridge](overview.md#ipc-bridge)), as main holds the addresses; renaming goes to the backend.

## Data

- **Reset preferences** puts every preference of `DEFAULT_SETTINGS` back (`defaultSettingsPatch`), the options of [Export](transcript.md#export) among them, applies 100% scale and says so in a toast. The recordings opened last are not a preference and stay; so do transcripts, models and recordings. Start transcription belongs to the queue and is not reset; Handle format is a preference the backend keeps, and goes back to `@olivia.brown`; so is the MCP server, which is turned off, and Use GPU of the GPU section, which is turned back on (`PUT /gpu/device`).
- **Delete all data** sends `POST /data/reset`: every transcript with its notes, speaker with its voice profile and recording made in Sonorus goes; imported audio files, models and preferences stay, but the backend turns the MCP server off and Use GPU back on. The switch in Integrations and the GPU status are read again. A toast says what was deleted, "Deleted 3 transcripts, 2 speakers and 4 files." The recordings, speakers and queue are read again and the notes left in memory are dropped, so the window behind shows the empty state. The calendars stay without their events and are refreshed at once (`refreshCalendars()`). The button is off while a transcription or a live recording runs, with the reason in a tooltip; the backend also refuses then, and its refusal is said in a toast.

Both ask first ([Confirmations](#confirmations)).

## Confirmations

A destructive step asks in `ConfirmDialog`, a danger `Modal` over Settings: the `alertdialog` role and focus on Cancel. Escape, the scrim and Cancel close only it, and Settings stays open. Focus goes back to the button that asked; when that is gone, such as the delete button of a model just deleted, to Settings. The confirm button is busy until the step is done. The scrim under it dims Settings again (`scrim="dim"`); `scrim="clear"` leaves the dimming to the scrim of Settings. Both are in Storybook, Modal → Over another window.
