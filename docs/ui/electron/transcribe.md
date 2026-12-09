---
sidebar_position: 10
---

# Transcription

What the UI needs to start a transcription: the models of the catalog, which one is the default, and the languages a job can be asked for. The code is in `ui/src/transcribe/`; the screens that use it are described on their own pages.

## Models

`useModels()` reads `GET /models` ([Data](data.md#client)). The rows of alignment models have only an id, whether they are installed and the download size, so their names are in `ALIGNMENT_MODELS` in `languages.ts`; every size the UI shows comes from the row. A build test (`tests/build/ui-alignment-catalog.test.js`) keeps its ids the same as the backend's `ALIGNMENT_CATALOG`, in its order.

A job needs a Whisper model and the alignment model of its language, and the diarization model only when it identifies speakers (`diarize`). That model comes with the app (`bundled` in `GET /models`): only a broken installation lacks it, and then a run goes with no speakers and a failed job says "Diarization model is missing, reinstall Sonorus". `jobBlockReason(state, language)` says what is missing in the order the backend checks it (`POST /queue/jobs` refuses the job with a 400 otherwise): `{ missing: 'whisper' }` or `{ missing: 'alignment', language }`, or null when the job can start. `blockMessage(reason)` is the text for the user. Every language of the list has a row in the catalog, English included. A detected language is known only once the job runs, where a missing model fails it with `alignment_model_missing`, and a language with no alignment model at all with `language_not_supported`. The backend refuses an explicit language outside the catalog with `language_not_supported`; no window offers one.

## The default model

There is no built-in default. Electron's settings keep the default Whisper model (`transcribeModel`) and the models that were the default before it (`transcribeModelHistory`, oldest first, at most five; `pushModelHistory`). `modelState(models, saved)` works the default out from what is installed with `resolveTranscribeModel`:

1. The saved model, if it is installed.
2. Otherwise the latest model of the history that is installed.
3. Otherwise the most accurate installed model: the last one in catalog order, from `tiny` to `large-v3`.
4. With no Whisper model installed, none.

A saved model that is not installed is therefore never used.

The UI saves the default when it changes. `useDefaultModelSync()`, called once by `App`, works it out again with every new answer of `GET /models`, so the first model downloaded and the default deleted are the same step. `defaultModelChange(previous, models, saved)` compares the saved model as it was installed in the catalog before with the default now: a change is saved with its history and said in a toast, "Whisper Tiny is now the default transcription model" or "No transcription model installed — download one in Settings". The first answer is the baseline: an installed default stays silently, a saved one that is no longer installed is replaced at once. Picking a model in Settings saves it with `selectTranscribeModel(id)` (`ui/src/platform/transcribe-defaults.ts`), the latest of the history, without a toast.

## Downloads

`useModelDownloads()` in `model-downloads.ts` holds the model downloads of the app, one store per API client: a screen that starts a download and one that only shows the model see the same download, and it goes on when the screen closes. `GET /models` does not tell of running downloads; this does.

- `start(id)` sends `POST /models/{id}/download`, with no token or other body, and follows `WS /ws/models/{job_id}`. A second start of a running download does nothing, and the backend also joins a second request for the same model to the running job.
- `download(id)` is `{ pct }` while it runs, else null. `outcome(id)` says how the last download here ended: `done`, `failed` (an error of the backend, a refused start or a lost connection) or `cancelled`. `failure(id)` is why a failed one failed, as the `code` of the backend's error event says ([API](../../api/endpoints.md#ws-wsmodelsjob_id)): `network` or `failed`; a refused start, a lost connection and a code this UI does not know (such as the `no_token` of an earlier backend) are `failed`. Starting again clears both. The words for each are `downloadFailureText()` in `ui/src/transcribe/download-errors.ts`. The backend's message, the exception as raised, is not shown; it is in the backend's log.
- `cancel(id)` sends `DELETE /models/{id}/download/{job_id}`. A cancel before the backend answered the start stops the job once it does.
- A finished download reads the catalog again, so the model shows as installed everywhere.

## Queue

The transcription queue is a section of the recordings list, above the others, while it has jobs: `QueueSection` in `ui/src/screens/Queue/`, in the `top` slot of `Sidebar`. An empty queue takes no room; the slot, shared with the [recording in progress](./live-recording.md) above the queue, is at most 40 % of the sidebar's height. A longer queue scrolls under its header as the list does, with its own `ScrollBar` and a `ScrollFade` at the bottom while more rows are below; the slot's sections pad their own sides, so the bar stands in the same column as the list's. The snapshots come from `useQueue()`, which `useQueueEventsSync()` keeps up with `WS /ws/queue`. With the sidebar closed it is a plate in the title bar ([below](#with-the-sidebar-closed)).

- **Header.** "Queue", like the titles of the other sections, with Paused or Paused while recording beside it while the queue stands still (`queueStateLabel()`). It has no button.
- **Rows.** `QueueRow` in `ui/src/components/` is a row of the recordings list: the same height, title and status slot. A job not transcribed, waiting or failed, is in the secondary text colour. Across the title of the running job a lighter band passes now and then (`ui/src/styles/shimmer.module.css`, `--duration-shimmer`); with reduced motion it is plain text. A failed job has a red dot in the slot, where a new recording has its blue one. For a screen reader the slot names the state of every row: Waiting, Transcribing or Failed.
- **Buttons.** They show at the end of a row with the pointer, the focus, or while the row's menu is open, and are reached with Tab when hidden. A failed job has Retry, which puts it back at the end of the queue (`useRetryQueueJob()`). Every job has a menu, opened by its More button or by a right click on the row: Pause queue or Resume queue (`queueToggle()`, `useQueueControl()`; a pause stops the running job at once and it waits again at its place), Transcription settings for a job that is not running (`EditJobDialog`, [Job settings dialog](#job-settings-dialog)), and Remove from queue, with the close icon, named and drawn the same in the More of a recording with a job ([A job's screen](#a-jobs-screen)). It asks first (`DeleteJobDialog`, `deleteJobPrompt()`): Remove "Title" from the queue?, with what becomes of the file under it.
- **Delete** asks first in a danger dialog (`DeleteJobDialog`, focus on Cancel) with the text of `deleteJobPrompt()`: an imported file (`sonorus-import-*` in `recordings/`) keeps the user's original, anything else is a live recording, deleted for good. It sends `DELETE /queue/jobs/{id}`, which stops the job first if it runs; a job already gone counts as deleted. The dialog plays its way out also when the last job goes and the queue with it.
- **Order.** A row is dragged with the mouse onto another, before or after it by the half the pointer is on (`dropPlace()`, `reorderJobIds()`), and the new order goes to `PUT /queue/order` (`useReorderQueue()`). The drag carries its own type, `application/x-sonorus-job`, so a row is never taken for files dropped on the window, whose drop zone takes only files. While a row is dragged the queue stays as it was when the drag began, and the latest snapshot shows after the drop. From the keyboard, Alt+Up and Alt+Down on a focused row move it a step (`moveJob()`); the row keeps the focus in its new place, and its button, which takes the focus, carries the keys in `aria-keyshortcuts`. The new order shows at once and is kept over the snapshots until the backend answers (`applyOrder()`): a snapshot from the socket in the meantime, such as the next step of the running job, would show the old order. A refusal brings the old order back.
- A refusal of the backend for any of these is a toast with its text; the queue shows what the backend has.

### With the sidebar closed

While the sidebar is out of sight, closed or given way to the right panel in a narrow window, the queue is a plate in the title bar before the Speakers button: `QueueTitlebarStatus` in `ui/src/screens/Queue/`, which `EditorScreen` gives to `Titlebar` as part of its `status`, showing `QueueStatus` from `ui/src/components/`. It is the plate of the [recording's control](live-recording.md), raised and round, and comes and goes as that control does (`appear`, `disappear`). What it shows is `queueBadge()` in `queue.ts`, from the queue snapshot:

| Queue | Plate | Button |
|---|---|---|
| A job runs, or jobs wait | Transcribing, glinting as the running job's row, and the number of every job in the queue | Pause queue |
| Paused by the user, or waiting to be started by hand | Transcription paused and the number | Resume queue |
| Only failed jobs | 2 transcriptions failed (1 transcription failed), in red | none |

A failed job among others that run or wait adds a red dot before the state, as on its row. The tooltip says it in full, such as Transcribing "Weekly sync", 3 waiting, 1 failed (the running job by `jobTitle()`). A click on the plate opens the sidebar, and the plate goes; from the keyboard the focus goes on to Toggle sidebar. Pause queue and Resume queue send what the row's menu does (`queueToggle()`, `useQueueControl()`), a refusal a toast. An empty queue has no plate, and neither has one held by a recording (`paused_by_recording`, or a recording in progress): the recording's control is there instead, and the queue is paused meanwhile anyway.

### Jobs over a finished recording

A job may work on a finished recording instead of making a new one (`kind`, `transcript_id`): transcribe it again or identify its speakers ([Transcript](transcript.md#transcribe-again-identify-speakers)), from More in the header or the [menu of a recording](overview.md#menu-of-a-recording) in the sidebar, which queues several selected recordings at once, in the order of the list. While it has one, the recording is in the queue alone: the list of recordings leaves it out (`queuedRecordingIds()`) and it is back there once the job is done or deleted. A click on its row in the queue opens the recording itself, read only while the job waits or runs, and the row is marked while it is open; so does a click on the notification of its failure. The job is on the recording's screen, under its header ([A job's screen](#a-jobs-screen)); it has no screen of its own. Its row shows the recording's current title (`jobTitle()`), which follows a rename while it waits. Its status says what it does (Waiting to be transcribed again, Waiting to identify speakers, Identifying speakers failed). Remove from queue says the recording stays as it is (`deleteJobPrompt()`): the job's audio is the recording's and is not deleted. A job that identifies speakers has nothing to change: no Transcription settings. One that transcribes again keeps the recording's title: the field is off in its settings.

### A job's screen

A job is shown on the screen of its recording, the same for every kind: a recording transcribed again or getting its speakers (`TranscriptPanel`), and a new file before it is one (`QueueJobPanel` with `QueueJobView`, picked by a click on its row or on the notification of its failure; the recording comes back when one is picked in the list or the job leaves the queue, finished or removed). `useJobControls()` (`ui/src/screens/Queue/job-controls.tsx`) gives both the same parts:

- **Header.** The recording's `TranscriptHeader`. A new file has its title as plain text, when it was added and the language picked for it (none when it is detected), Copy transcript and Export off, and no Delete recording.
- **Status**, under the header (`JobStatus`): `jobStatusText()`, in the secondary colour; the step of the running job glints like its row, also with reduced motion, with how long it has run after it. Waiting in the queue, or Waiting, transcription paused (Waiting to be transcribed again, transcription paused, and so on for a job over a recording). For a failed job, in red, the model that is missing, No alignment model for "Bulgarian" for a detected language without one (named by `spokenLanguageName()`, the English name from `Intl.DisplayNames`, or its code), what happened for a failure the user can do something about, or else Transcription failed; what to do about it on a line under it (`jobAdvice()`).
- **One action**, small, on the status line: Resume while the queue is paused, Pause while it runs, waiting or running alike (`queueToggle()`, `useQueueControl()`; a pause stops the running job at once and it starts over later), Retry for a failed job in place of either (`useRetryQueueJob()`).
- **More.** First in the header's More, before Transcribe again and Identify speakers (off, In the queue), with no line between: Transcription settings for a job that can have them (`canEditJob()`: not running, not one that identifies speakers) and Remove from queue (`jobMenu` of `TranscriptHeader`).

The inspector shows nothing for a new file; the player shows the job's progress while it runs ([Progress of the running job](#progress-of-the-running-job)). The failures with advice, by `error_code` ([API](../../api/endpoints.md#job)):

| `error_code` | Status | Advice |
|---|---|---|
| `whisper_model_unknown` | Whisper model "large-v0" is not available | Choose another model in Transcription settings. |
| `out_of_memory` | Not enough video memory | Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings. |
| `out_of_ram` | Not enough memory | Close other apps, then retry. |
| `audio_unreadable` | The file could not be read | It may be damaged or not an audio file. Remove it from the queue and import the file again. For a job over a finished recording: Remove it from the queue: the recording stays as it is. |

A failed job's whole error, as the backend gave it, is folded under Show log, as the text of a review card is (`Reveal`), and scrolls past `--size-queue-log`. This is where the error stays once its toast is gone.

In Storybook, `Screens/Editor` shows the whole app on the fixtures' queue: With queue (a job of each kind, every button working, a file that could not be read and a job out of video memory among them), With queue paused, Queue transcribing (a job that finishes, with its toast), Queue failed, With long queue (more jobs than the slot holds), Recording with long queue, and the plate of a closed sidebar in Queue sidebar closed, its Paused and Only failed; `Screens/Queue/Job view` shows a new file's screen in each state, and `Screens/Queue/Job status` the status with its action.

### Progress of the running job

What the backend reports while a job runs ([Transcription Queue → Progress](../../services/TranscriptionQueue.md#progress-of-the-running-job)): the snapshot's `progress` (share done, seconds run, seconds left or null) and Whisper's text as `text_fragments` events. In Storybook, `Screens/Queue/Transcription progress` plays a job of a 24-minute recording through as fast as a real one, with the queue, the centre and the player.

- **Row.** The running job's row says about how long is left at its end (`QueueRow`'s `meta`, `remainingShort()` in `ui/src/screens/Queue/progress.ts`: `5 min`, `<1 min`, `1 h 20 min`), in the caption font, the secondary colour and digits of one width; nothing while the backend cannot tell yet. It gives way to the row's buttons with the pointer, the focus or an open menu.
- **Status.** After the step comes how long the job has run as a person would say it, `4s`, `1m 12s`, `1h 4m` (`elapsedText()`), in the secondary colour with digits of one width. `useElapsed()` counts it on every second between snapshots: loading the models reports nothing for a while.
- **Text so far.** Under the status, Whisper's text as it comes (`useJobText(jobId)` in `ui/src/api/queries.ts`: `useQueueEventsSync()` keeps it in the query cache from the events, `withTextEvent()` in `ui/src/api/job-text.ts` adds each event, takes a whole text with `reset` and skips a fragment it has already). `PartialTranscript` in `ui/src/components/` lays it out as the transcript will be: each piece a turn of a speaker not worked out yet, whose `TurnHeader` (kind `pending`) has grey shapes breathing where the avatar and the name will be, and the time the piece starts at; the text in the transcript's own type. New text is typed a word at a time, each word coming in softly, faster while it lags behind; text that was there when the view opened, or that comes whole at once (a window connecting mid-job gets the text so far in one event), shows whole; with reduced motion, all at once. While Whisper runs (step `Transcribing audio…`) a glinting Transcribing… stands under the last piece; before the first piece there is nothing. The whole view scrolls, as a transcript does, and follows the typing to its end until the user scrolls up, and again once they are back at the end (`useStickToBottom()`). Once the header has scrolled away a compact bar stands at the top, as over a transcript: the title, the step and the time (`JobStep`), and the header's buttons with the job's items in More (`TranscriptHeader` with `sticky` and `status`). The text can be selected and copied, not edited or played. When the job is saved, the recording opens with its speakers as usual. A live recording's job shows the live text kept with it: alone while it waits or failed, dimmed after the full pass's text while it runs ([Live recording](live-recording.md#the-recordings-page)).
- **Player.** `EditorPlayer` gets the job in the centre (`jobId`: the one picked, or the open recording's) and, while it runs, shows `JobPlayer`: off as any player with nothing to play, buttons and clocks dimmed, the clocks those of any player (00:00, and the length of the job's audio). Only the waveform is not dimmed: the levels of the job's audio (`useJobWaveform()`, `GET /queue/jobs/{id}/waveform`) with each bar the share reaches turning from grey to the accent colour softly, over `--duration-fill` on an even curve, so the colour is seen to flow in bar after bar; the bar worked on now breathes (`Waveform`'s `processed`; both still with reduced motion). It fills once, by the share of the whole job, and never goes back. Snapshots come in steps (Whisper reports a pair of chunks at a time, seconds apart on the CPU), so `useSmoothFraction()` (`ui/src/screens/Queue/smooth-progress.ts`) moves the fill on between them at the job's pace, as far as `AHEAD_SECONDS` of it, eases to each new share (`EASE_SECONDS`) and waits when it went ahead; it draws at most 30 times a second. With reduced motion the fill takes each share as it comes. A recording that was playing when its job started is paused.
- **Over a finished recording.** A recording transcribed again shows, while its job runs, the new text as it comes under the status, in place of the current version, which stays until the new one is saved ([Transcript](transcript.md#transcribe-again-identify-speakers)). A recording whose speakers are identified keeps its text under the status. Both show the progress in the player and the queue row, and the compact header that stays while the text scrolls says the job's step and how long it has run after the title (`JobStep`, `TranscriptHeader`'s `status`).

### Finished and failed jobs

`App` passes every queue event to `useQueueToasts()`, which shows what `queueEventToast()` makes of it (`ui/src/screens/Queue/queue-toasts.ts`):

- `job_done` — a toast "Title" is ready, with Open. Open asks `EditorScreen` for the recording (`openRequest`, a new object each time, so the same recording can be asked for again after leaving it). The toast goes as soon as its recording has been in the list of recordings and is no longer there (deleted in the Editor, or Delete all data), and Open opens nothing that the list has lost. A recording only just made may be missing from a list loaded before it, so that alone does not close the toast.
- `job_failed` — an error toast Transcription failed: "Title", or for a failure with advice its reason: Whisper model not available for "Title", Not enough video memory for "Title", Not enough memory for "Title", Could not read the file of "Title" (`failureToastMessage()` in `queue.ts`); the advice is in the centre once the job is picked. A job that failed on a missing alignment model has the [Alignment model dialog](#alignment-model-dialog) instead. One that failed with `language_not_supported` has the error toast: there is nothing to download, and the way out is another language in the job's Transcription settings, then Retry.

While the window is not in front, or closed to the tray, the main process also tells of both with a system notification, whose click opens the recording, the failed job or the Alignment model dialog ([Overview → Tray and quitting](overview.md#tray-and-quitting)).

## Alignment model dialog

A job in a language whose alignment model is not downloaded fails mid-pipeline with `alignment_model_missing`, as a detected language is known only then. `useAlignmentDialogs()` in `ui/src/screens/Queue/`, called by `App`, takes these `job_failed` events from `useQueueEventsSync()` and shows `AlignmentDialog` for the language of the job, so the model can be downloaded and the jobs retried without going to Settings.

- **Waits for open windows.** While another window is open, such as New transcription or Delete recording, the dialog waits and the job shows as failed in the queue; it opens when no window is left (`useOpenModalCount()`). Once shown it stays until closed.
- **One per language.** Several jobs often fail on one model: a language already shown or waiting is not added again. Languages wait in the order their jobs failed and are shown one at a time. Once a dialog is closed, the next failure of its language opens it again.
- **Offer.** The language, its name in itself and the size of the model, with Download and Dismiss.
- **Downloading.** Titled Downloading Czech model (short enough for one line in the small dialog with any language of the catalog; the text under it says it is the alignment model). The progress in per cent, with Cancel, which stops the download and closes the dialog. The download is the app's ([Downloads](#downloads)): a download of the model started elsewhere shows here as progress, and closing the dialog leaves it running.
- **Ready.** The model is installed, also when it already was by the time the dialog opened. One button, Retry transcription or Retry N transcriptions, puts every job that failed on this model back at the end of the queue, in queue order (`POST /queue/jobs/{id}/retry`); a refusal is a toast. With no such job left there is only Close.
- **Failed.** The last download of the model from this dialog ended without it. Try again starts it anew; Open Settings closes the dialog and opens [Settings](settings.md).

## Job settings dialog

`EditJobDialog` in `ui/src/screens/Queue/` changes the title, the model, the language and Identify speakers of a job that waits or failed; `canEditJob()` is false for the running one, which the backend refuses to change, and for one that identifies the speakers of a recording. A job that transcribes a recording again keeps its title (`titleFixed`). It is what Transcription settings opens, in the menu of a queue row and in the centre for a picked job ([Queue](#queue)).

- It starts with the job as it is, the title focused. The lists are those of the import dialog: models and languages without their models are off. The job's own model stays in the list when it has been deleted, until another is picked.
- Save sends only what changed (`jobEditPatch()`), the title trimmed, Detect as null, through `useUpdateQueueJob()` (`PATCH /queue/jobs/{id}`). Nothing changed closes without a request. Enter in the title saves, Escape closes without saving.
- A blank title or one over 200 characters is an error under the title; the next change clears it.
- A refusal of the backend shows above the buttons, as in New transcription (`RefusalNote`, `refusalOf()` in `ui/src/transcribe/refusals.ts`, shared by both), and the dialog stays open. A model not installed comes with Open Settings, which opens Settings over the dialog on that model's section; the next change clears it. A Whisper model outside the catalog (`whisper_model_unknown`, such as one a later version dropped) comes without it: nothing can be downloaded, another model is the way out. A job that started running meanwhile (`code: job_running`) cannot be edited any more: the refusal stays and Save is off.

`JobSettingsDialog` is its view, for the stories of its states.

## Languages

`LANGUAGES` is the list a job can be asked for, Detect automatically first. `auto` is what the settings and the screens keep; the API takes it as null (`apiLanguage`). `languageName(code)` is the name for the user.
