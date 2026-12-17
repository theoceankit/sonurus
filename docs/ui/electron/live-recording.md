---
sidebar_position: 3
---

# Live Recording

How live recording works: sources, capture per platform, the window's side of the flow, and the files involved.

## Overview

The user clicks **+** in the titlebar, chooses audio sources in the New recording dialog, and starts recording. Recording runs **in the background** — the app remains fully navigable. A Recording row with the title appears in the sidebar, and the recording control in the title bar: a button per source that mutes it, shows its sound and switches its device, the time and Stop. Stop ends the recording and adds it to the transcription queue.

**Architecture:** the backend records both tracks — the microphone and system audio, one capture process per track — and owns the recording from start to the queue ([Live Recording Service](../../services/LiveRecordingService.md)). The window starts it, shows it from the queue snapshot and stops it; nothing of it lives in the window, so it goes on when the window is closed to the tray, and a new window shows it as live and can stop it. Quitting Sonorus while it records asks first and stops it, saved and queued, before the app quits ([Tray and quitting](overview.md#tray-and-quitting)). On every OS each track is brought to the same loudness with one constant gain and the two tracks are merged with `ffmpeg` (see [AudioCaptureService](../../services/AudioCaptureService.md#loudness-levelling-and-mic-merge)).

---

## Architecture

### Capture per platform

| Platform | Microphone | System audio | Notes |
|---|---|---|---|
| macOS 14.2+ | `sonorus-capture --input <uniqueID\|default>` (AVCaptureSession) | `sonorus-capture` (Core Audio tap of every process) | Built with `npm run build:capture`; Microphone and System Audio Recording permissions, asked for the app that started the backend; a refused system audio permission gives silence, not an error |
| Linux | `parec -d <input source>`, mono | `parec -d <monitor_source>` (PulseAudio / PipeWire) | Inputs and outputs by name from `pactl`; without `pactl` only the defaults; needs `pulseaudio-utils` (`libpulse` on Arch Linux) |
| Windows | `sonorus-capture.exe --input --device <id\|default>` (WASAPI) | `sonorus-capture.exe --device <id\|default>` (WASAPI loopback) | Built with `npm run build:capture:win`; writes silence while nothing plays; a microphone switched off for desktop apps fails the start |

### Source enumeration

`GET /audio/capture/sources` returns the system audio sources and `GET /audio/capture/inputs` the microphones, by name (the default microphone is not listed: it is `null`). New recording and Settings → Audio devices show these lists; virtual inputs such as Stereo Mix or VB-Cable are not offered as system audio (any output device can be chosen directly). The window asks for no media permission: Electron refuses every permission request of the page (`setPermissionRequestHandler` in `electron/main.js`).

**Flow:**

```
POST /audio/recording/start  { mic, mic_device, system, system_source, title, whisper_model, language }
  → models checked (400 with a code if one is missing), queue paused, each track started
  → 400 with the reason if a track cannot run — shown as a toast, nothing records
  → the live recording: { phase: "live", title, started_at, sources }, also in the queue snapshot
[user records… the window may be closed and opened again]
POST /audio/recording/stop
  → answers at once: phase "stopping"
  → the tracks stop, are levelled and mixed into recordings/sonorus-rec-<id>.wav, queued with the
    title, model and language of the start; the queue is let go last
  → WS /ws/queue: the snapshot with recording null and the new job, or recording_failed;
    recording_system_silent before the snapshot when a macOS system track held zeros only
PATCH /audio/recording/sources/{kind}  { on?, device? } while live
  → mute, unmute or switch a source; the recording goes on
A capture process that ends by itself (a microphone unplugged) → the same stop + recording_source_lost
```

---

## In the window

The backend records and writes every file; the window drives and shows the recording.

- **Starting.** New recording ([Home](./home.md#new-recording-dialog)) picks the sources and devices and calls `start()` of `RecordingProvider`, which sits in `App` above the screens, so a recording shows while the user moves between them. It sends `POST /audio/recording/start` and shows Starting until the backend answers. A start with the microphone on macOS that has taken 2 s shows the toast "Answer the macOS prompt to allow the microphone." until the backend answers (`micPrompt` of `RecordingProvider`): the system's prompt for the microphone is likely up, maybe behind the window, and the backend waits for its answer. A refusal is a toast "Could not start recording: …" with the backend's reason; a microphone the system does not let record has a button that opens where to allow it ([Permissions](#permissions)).
- **Recording.** The state comes from the queue snapshot (`recording`), which `useQueueEventsSync` keeps up from `WS /ws/queue`: a window opened mid-recording shows it from its first snapshot, its muted sources and devices too. The sidebar shows a Recording section above the list of recordings with one row (`LiveRecordingRow`): a red dot the size of the new-recording dot, breathing, and the title. While the backend gets ready or finishes the dot is grey and still; Starting and Stopping are its label for a screen reader, the words themselves show in the title bar. The row has no time and no Stop button, both are in the title bar; a click on it opens the [recording's page](#the-recordings-page), and it is tinted, as a picked queue row is, while the page is in the centre. A right click on it (or the menu key, Shift+F10, on the focused row) opens its menu, and the row stays tinted as under the pointer while it is open: Show recording opens the page as a click does; Mute microphone or Unmute microphone and Mute system audio or Unmute system audio do what the source's button in the title bar does, a source the recording was not started with too; Stop recording stops at once, without asking, as Stop in the title bar. System audio this computer cannot record is a dim item, System audio not available (the whole reason is in the tooltip of its button in the title bar; it does not fit the width of a menu). While the backend gets ready or finishes, every item but Show recording is dim. The menu has no devices: the arrow of a source in the title bar switches them.
- **The control in the title bar** (`LiveRecordingControl`, `RecordingControl`) shows the same recording whether the sidebar is open or not, before the Speakers button, where the [queue's plate](transcribe.md#with-the-sidebar-closed) gives way to it: on one raised plate a button per source, then the time and Stop, in the red of a recording. The time counts from `started_at` of the backend, so a late timer adds nothing and a new window shows the right time; while live it is a button that opens the [recording's page](#the-recordings-page) (Show recording in its tooltip). It comes in when the recording starts (fading in and growing slightly from its right edge, `appear`) and goes the same way once the recording has been queued (`disappear`), still showing Stopping on its way out.
  - A source's icon mutes it with a click and unmutes it again (`PATCH /audio/recording/sources/{kind}`); muted, it is red with a struck-through icon (`microphone-off`, `system-audio-off`). A source the recording was not started with shows muted, and turning it on records it from then on. Muting stops its capture: nothing of it is recorded until it is on again, and the saved recording has silence there.
  - Beside the icon, three bars move with the source's sound (`LevelBars`, from `WS /ws/recording/levels`, about ten times a second, `useRecordingLevels` while the control is on screen); in silence they rest as dots. Under the pointer or the focus an arrow takes their place, always shown while the source is muted; it opens the source's devices (the lists of New recording, asked again for each recording), the current one checked. Choosing one switches the source without stopping the recording and is saved as the device New recording offers next (`recordingMicDevice`, `recordingSystemDevice`); a muted source only takes it for when it is on.
  - A click shows at once, its colour fading over the base duration; the backend catches up (starting a capture takes it up to half a second on Linux). Clicks meanwhile are kept: one request per source at a time, and what was asked last is sent next. A source that cannot start is a toast "Could not turn on the microphone: …" (or "Could not switch the …"), with the button of [Permissions](#permissions) for a microphone the system does not let record; it goes back to off and the recording goes on. System audio this computer cannot record is dim, not red, with the reason in its tooltip and no arrow.
  - Stop stops at once, without asking. While starting or stopping the sources do nothing and the time reads Starting or Stopping; under the pointer an arrow shows in place of the bars, dim.
- **Stopping.** Stop sends `POST /audio/recording/stop` and shows Stopping; the recording ends when the snapshot no longer has it, with the new job at the end of the queue. A refused Stop is a toast "Recording error: …" and the recording goes on. A `recording_failed` event is a toast "Recording error: …"; `recording_source_lost` says "The microphone was disconnected. The recording was stopped and saved." (or "System audio was lost. …") — the recording is in the queue (`queueEventToast()` in `ui/src/screens/Queue/queue-toasts.ts`). `recording_system_silent` is a hint, not an error, shown for 10 s: "No system audio was heard in "…". If something played, allow Sonorus in System Settings → Privacy & Security → Screen & System Audio Recording.", with Open System Settings ([Permissions](#permissions)). The recording is in the queue all the same.
- **Elsewhere.** While a recording runs New recording says so and only offers Import files, and Delete all data in Settings is off.

## The recording's page

A recording has one page from its start to its transcript: the recording while it records, its job in the queue once it stops, the transcript once the job is saved. The centre follows it (`selection.ts`: `showRecording` keeps the job id as `follow`; the `job_done` event of that job, passed down from `App` as `jobDone`, opens its transcript). Start in New recording opens it in the window that started it (`startedHere` of `RecordingProvider`, the `job_id` of the recording the backend answered with); the Recording row and the time in the title bar open it in any window, and so does its row in the queue once it stops (`showJob` follows a job too). Its transcript opening by itself has no "is ready" toast. Picking anything else stops following it: a job done after that opens nothing, and its toast shows.

- **While it records** (`LiveRecordingPanel`, laid out by `QueueJobView`): the title and when it started, Recording with its time, glinting as a running job's step, Starting or Stopping while the backend gets ready or finishes. Opened while a start waits for the macOS prompt for the microphone, it says the same as the toast under Starting. Under it the text the [light pass](../../services/LiveTranscription.md) makes (`useRecordingText()`, from `text_fragments` events whose owner is the recording), in `PartialTranscript` as a running job's text, with no line under the last piece. A stretch the light pass skipped to keep up is one line, Skipped 1:12 to keep up, in the secondary colour. Without text the status line says why: Getting live text ready… while the model loads, or that live text is off, its model not downloaded, or the backend's own sentence of a failure (Live transcription stopped: …), each saying the text will be there once the recording is transcribed. Once the model runs, the status line alone stands until the first phrase. The recording goes on in every case.
- **Once it stops** the page is its job (`QueueJobPanel`, the same job id), with the live text the backend kept with it (`useJobLiveText()`, `GET /queue/jobs/{id}/live-text`, asked only for a job with `has_live_text`): whole, while the job waits or after it failed; while the job runs, the full pass's text first and, dimmed after it, the live text from where the full pass's last piece ends (`PartialTranscript`'s `tail`).
- **Live text on or off** is a setting, off by default (Settings → Models → [Live transcription](settings.md#models)). `start()` sends `live_model` (`liveTranscriptionModel`, Whisper Base by default) only when it is on, read at the start; the snapshot's `recording.live` says how the light pass is doing.

In Storybook, `Screens/Recording/Recording page` shows the page in each state, and `Components/Partial transcript` the skipped stretch and the dimmed live text.

---

## Permissions

macOS asks for the Microphone and System Audio Recording permissions on the first recording that needs them; Windows has a switch for the microphone of desktop apps; Linux asks for nothing.

- **Microphone refused** (macOS, or the switch off on Windows): the start, or turning the microphone on while recording, is refused with `code` `mic_permission_denied` and a `detail` that says where to allow it.
- **Microphone prompt left unanswered** (macOS): the helper says it has put the prompt up (`ASKING`, [AudioCaptureService](../../services/AudioCaptureService.md)) and the backend waits 2 minutes for the answer; with none, `code` `mic_permission_unanswered` and "macOS is still waiting for your answer to the microphone request. Allow Sonorus, then start the recording again." While it waits a toast says to answer the prompt ([Starting](#in-the-window)).
- **System audio** (macOS) gives silence, not an error, when it may not be recorded: the hint after the recording ([Stopping](#in-the-window)), see [System audio permission](#system-audio-permission-macos).

The window picks what to show by the `code` alone (`captureStartError()` in `sources.ts`), never by the words of the message. Each of these toasts stays 10 s and has a button that opens the page of the system's settings where the permission is given (`privacySettingsAction()` in `ui/src/platform/privacy-settings.ts`): Open System Settings on macOS (Privacy & Security → Microphone, or Screen & System Audio Recording), Open Settings on Windows (Privacy & security → Microphone). The window names only the kind; main opens the address it keeps for it (`electron/privacy-settings.js`, [IPC bridge](overview.md#ipc-bridge)). Where the OS has no such page there is no button.

---

## Starting and stopping from the tray

The tray menu has one recording item ([Tray and quitting](overview.md#tray-and-quitting)). New recording brings the window to the front, making it again if it was closed to the tray, and opens the New recording dialog; the recording starts only with Start recording there. With Import files open, that dialog stays; with New recording open, it keeps what it has, also the title named after the app of a call. Stop recording brings the window up the same way with the Stop recording? question, and the recording stops only with Stop recording there. Both use the same intents as a click on a notification, and errors show as toasts in the window. The main process sends no start or stop for them.

While there is a recording, the menu also has its sources, between separators after the recording item: Mute microphone or Unmute microphone and Mute system audio or Unmute system audio, by `on` of the source in the queue snapshot. They do what the source's button in the title bar does, without the window: the main process sends `PATCH /audio/recording/sources/{kind}` itself, and the snapshot that follows changes the menu, the title bar and the sidebar alike. A source the recording was not started with shows as Unmute, and turning it on records it from then on. System audio this computer cannot record is a dim item, System audio not available. While the backend gets ready or finishes the source items show, dim; without a recording, or while the connection to the backend is lost, there are none. There is no choice of devices: the arrow of a source in the title bar switches them. A source that could not be changed (no permission, its device gone) is a system notification, Could not turn on the microphone (or system audio, or Could not change … for a mute), with the backend's reason; a click on it brings the window up. It shows only with Show notifications on ([Settings](settings.md#notifications)); the line goes to the log (`[tray]`) in any case. The recording goes on. A recording that stopped meanwhile (409) is no error: the next snapshot drops the items.

## Calls starting and ending

Sonorus can suggest a recording when a call seems to start, and its end when the call seems to end. The backend tells; the Electron main process decides, by Settings → Notifications ([Settings](settings.md#notifications)), so it works with the window closed to the tray. Nothing records without the user.

- **Signals.** [MicActivityService](../../services/MicActivityService.md) sends `mic_app_active` when another app has held a microphone for 15 s with no recording running, and `call_ended` (`mic_released`) when, during a recording, every other app has let go of it for 15 s. [LiveRecordingService](../../services/LiveRecordingService.md) sends `call_ended` (`silence`) when no track had sound for 5 minutes. All go over `WS /ws/queue`, which the main process listens to as the window does (`electron/backend-events.js`, reconnected after a backend restart); the window ignores them.
- **What happens** (`promptFor()` in `electron/recording-prompts.js`). Nothing with Show notifications off. A start, when suggestions are on, no recording runs and the app counts (any app, or one of the selected): a notification "Looks like a call started in Discord" (without the name where the system does not give it), "Click to start recording." An end, while the recording is live: Suggest stopping — "Looks like the call ended", "Click to stop recording." (after silence: "Nothing was heard for 5 minutes. Click to stop recording."); Stop recording automatically — `POST /audio/recording/stop`, which answers before the recording is saved, so the notice waits for how it ended over `WS /ws/queue`: a snapshot without the recording gives "Recording stopped and saved" with the title, a `recording_failed` event "Could not save the recording" with the title and the error, and no word in 60 s (the backend went down) "Recording stopped", "Standup. Open Sonorus to see whether it was saved."; Do nothing. Every app of a `mic_app_active` is remembered in `micApps` of `app-state.json`, for the list of selected apps.
- **A click** brings the window to the front, making it again if it was closed to the tray, and leaves an intent for it: the page takes it when it loads (`takeWindowIntent()`), and a page already open is told one waits (`onWindowIntent`). New recording opens with the title named after the app ("5 Nov 14:30 Discord call"); Stop recording? asks "Standup" is still recording. Stop it and add it to the queue? (with the title of the recording) with Keep recording and Stop recording (`StopRecordingDialog`). The question waits up to 5 s for a page that has not yet heard of the recording, and goes by itself when the recording ends. The notification shows also when the window is open and in front.
- **Per OS**, below.

| OS | Start of a call | End by the microphone | End by silence | Clicks |
|---|---|---|---|---|
| Linux | With `pactl`, named | With `pactl` | Yes | On the notification as a whole, no buttons; a notification server that does not send clicks shows it but opens nothing |
| Windows | Named (`sonorus-capture.exe --watch-mic`) | Yes | Yes | On the notification; needs the AppUserModelID, which the main process sets: `build.appId` in the installed app, the exe path in a dev run (`appUserModelId()`) |
| macOS 14.2 and newer | Named (`sonorus-capture --watch-mic`) | Yes | Yes | On the notification |
| macOS before 14.2 | Without a name: the system only says a microphone is in use | No | Yes | On the notification |

---

## Key files

| File | Role |
|---|---|
| `app/services/live_recording_service.py` | The recording from start to the queue |
| `app/services/audio_capture_service.py` | Platform drivers, ffmpeg merge |
| `app/api/routers/audio_capture.py` | `/audio/capture/*` and `/audio/recording/*` endpoints |
| `native/macos/sonorus-capture/main.swift` | Swift helper — the Core Audio tap, the microphone and the microphone watch — build with `npm run build:capture` (requires Xcode Command Line Tools: `xcode-select --install`) |
| `native/windows/sonorus-capture/main.cpp` | C++ WASAPI helper, loopback and input, and the microphone watch (`--watch-mic`) — build with `npm run build:capture:win` (MSVC Build Tools on Windows, or mingw-w64) |
| `ui/src/recording/` | `RecordingProvider.tsx` (start, stop, the state from the snapshot), `useRecordingSetup.ts` (the dialog's sources and devices), `sources.ts`, `LiveRecording.tsx` (the sidebar section and the title bar control), `LiveRecordingPanel.tsx` (the recording's page), `levels.ts` (the levels of the sources), `StopRecordingDialog.tsx` (the question of a call that ended) |
| `app/services/mic_activity_service.py`, `app/services/track_silence.py` | Which other apps hold a microphone; the silence of the tracks |
| `electron/backend-events.js`, `electron/recording-prompts.js` | The queue events in the main process; notifications of a call, the automatic stop |
| `ui/src/platform/window-intent.ts`, `ui/src/screens/Settings/NotificationsSection.tsx` | The dialog a notification opens; Settings → Notifications |
| `ui/src/components/SourceToggle/`, `LiveRecordingRow/`, `RecordingControl/`, `LevelBars/` | A source of the dialog, the recording's row, the control in the title bar, the bars of a source's sound |
| `ui/src/screens/Settings/AudioSection.tsx` | Settings → Audio devices |
| `electron/main.js` | Refuses the page's permission requests; `SONORUS_CAPTURE_BIN` env |
| `electron/privacy-settings.js`, `ui/src/platform/privacy-settings.ts` | The settings page of a capture permission, and the toast button that opens it |
| `electron/preload.js` | Exposes `getPlatform` via `contextBridge` |

---

## Notes

### macOS sample buffers

The microphone's sample buffers are copied with `CMSampleBufferCopyPCMDataIntoAudioBufferList`: `CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer` refuses buffers without per-sample sizes (`kCMSampleBufferError_BufferHasNoSampleSizes`, -12737).

### Electron permissions

`session.defaultSession.setPermissionRequestHandler` in `app.whenReady()` refuses every permission request of the page, `media` included: the backend records, and without a handler Electron would grant them all.

### System audio permission (macOS)

System audio is a Core Audio process tap (`AudioHardwareCreateProcessTap`, macOS 14.2 and newer), recorded under the System Audio Recording permission of the app that started the backend: Sonorus in the installed app, the terminal under `npm start` or a backend started by hand. The system asks once, when the first tap starts, and only if that app's `Info.plist` says why (`NSAudioCaptureUsageDescription` in `build.mac.extendInfo`); without the key, or when the user refused, the tap runs and gives zeros, with no error. So the backend cannot tell a refusal from nothing playing: when the system track of a saved recording held zeros only (`AudioCaptureService.only_silence()`), a `recording_system_silent` event says where to allow it. The permission is listed under System Settings → Privacy & Security → Screen & System Audio Recording (System Audio Recording Only) and reset with `tccutil reset AudioCapture com.sonorus.app`. Screen Recording is not used.

The microphone is asked for on the first microphone recording and listed under Microphone. `com.apple.security.device.audio-input` in `build/entitlements.mac.plist` lets the hardened runtime use it; the tap needs no entitlement.
