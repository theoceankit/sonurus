---
sidebar_position: 6
---

# Transcript

The centre panel of the Editor in the UI: the header of the recording, turns, paragraphs and what happens over them.

```
EditorScreen → TranscriptPanel → TranscriptHeader
     │                         → TranscriptList → TurnHeader, Paragraph
     │                         → SpeakerMenu, the bar over selected text
     └ useTranscriptPlayback() → playback, shared with the player
```

## Without speakers

A transcript with `diarized: false` shows its paragraphs with no turn header, and the menu of a paragraph has no Change speaker. Copy transcript and [Export](#export) give the title and the paragraphs. The player has no speaker name over the time. Such a recording is one turn; the list draws it in blocks of ten paragraphs with no gap between them (`listBlocks`), so the browser leaves out the blocks off screen as it does turns, and a selection over two blocks is still one quote.

## Transcribe again, Identify speakers

More in the header, plain or sticky, has Transcribe again above Delete recording, and, for a recording without speakers that has speech, Identify speakers. Both put a job over the recording into the queue ([Transcription](transcribe.md#jobs-over-a-finished-recording)); when it is done the recording's text and speakers are replaced, its title and note stay.

- **Transcribe again** opens `TranscribeAgain` (`TranscribeAgainDialog.tsx`): the model, the language and Identify speakers of New transcription (`TranscribeFields`), with the defaults of Settings until changed, and a line that says the text and speakers are replaced with the user's edits and speaker changes. A missing model is said as in New transcription; a refusal stays above the buttons (`RefusalNote`). Transcribe again sends `POST /transcripts/{id}/transcribe-again` (`useTranscribeAgain()`) and closes.
- **Identify speakers** sends `POST /transcripts/{id}/identify-speakers` at once (`useIdentifySpeakersAction()` in `identify-speakers.ts`). Without the diarization model, or the alignment model of the recording's language, it sends nothing and a toast says which, with Download in Settings (`identifyMissing()`).
- **While the recording is in the queue** (`useTranscriptJob()`: a job with its `transcript_id`, waiting, running or failed) it is in the queue's section of the sidebar and not in the list of recordings, and its row there opens it ([Transcription](transcribe.md#jobs-over-a-finished-recording)). Both items are off with In the queue. A line over the transcript says what the job does (`TranscriptJobNotice`: Waiting in the queue to be transcribed again, Transcribing again…, Identifying speakers failed and so on) and that the text and speakers can be changed once the recording leaves the queue; Show in queue picks the job ([A job in the centre](transcribe.md#a-job-in-the-centre)). The paragraphs keep Play and Copy and lose Edit, the double click, Delete and Change speaker; a turn's name opens no menu. An edit or a menu left open closes when the job comes. The title and the note can still be changed. After the job failed (`jobHoldsRecording()` is false) the recording is as it was: the line says so and to retry or delete the job in the queue, and the text and speakers can be changed again; Transcribe again and Identify speakers stay off with In the queue until the job is deleted, and a retry makes the recording read only again.
- When the job is done, `job_done` refreshes the transcript, the list and the speakers, and the new text shows in place.

## Turns and paragraphs

`buildTurns()` in `ui/src/screens/Editor/transcript.ts` makes a turn of the neighbouring segments of one speaker, however long the pause between them. Nothing is merged in the data: each segment stays a paragraph, because the API plays, edits and deletes segments. A speaker with no name is `Unknown speaker N`, numbered by first appearance in the recording.

The paragraphs of a turn follow each other with no space between them, so a turn reads as one block, and turns are 12 px apart. The bar of a paragraph's actions appears on hover and focus and sits on the paragraph's top edge, half above it, so it covers only the ends of two lines: the paragraph's first line and the last line of the paragraph or the speaker line above. A paragraph whose top edge is right under the sticky header has the top half of its bar under the header too; scrolling a little shows it whole.

## Long recordings

A recording of three hours is about 3600 paragraphs, so the list renders little and draws less:

- A turn off screen is left out by the browser through `content-visibility: auto`. There is no virtual list, so selecting text works across any number of turns. `--size-turn-estimate` is what a turn counts for until it has been drawn once, and the scrollbar settles as turns get seen.
- A row learns what concerns it from a store (`createKeyStore()`, `useIsKey()` in `ui/src/media/active-segment.ts`). `followActiveSegment()` works out the segment playing once per tick and wakes the rows only when it changes, so a tick inside a segment renders nothing and a change renders two paragraphs. Editing and the open speaker menu work the same way.
- A paragraph makes its bar of actions and its field only while it needs them.
- A speaker highlighted in the inspector renders no row. A turn carries its speaker in `data-speaker`, and one listener in `TranscriptList` sets `data-highlighted` on that speaker's turns and takes it off the others; a speaker of a long recording may have a thousand turns. Nothing is measured. The tone sits on an element inside the turn, so a turn left out off screen works out no colour and runs no transition.
- `sameTurn` compares a turn by its segments. TanStack Query keeps the objects of unchanged segments when new data arrives, so saving one paragraph renders that paragraph, and a refresh that changes nothing, such as a job finishing on another recording, renders none and leaves the scroll and the audio alone.

`VITE_SONORUS_FIXTURES=1 VITE_SONORUS_FIXTURE_BOARD=longRecording npm run dev:ui` opens a long recording on fixtures, and `Screens/Editor/Transcript/Long recording` in Storybook shows it with no sound. On fixtures it opens slowly, because its test audio is made in memory first; the transcript itself takes a fraction of a second.

## Behaviour

- **Changing a speaker.** The avatar and the name of a turn are one button: a click on either opens the speaker menu under it and changes the whole turn. The time stands 8 px after the name and nothing appears between them, so it never moves; a long name ends in an ellipsis before it. Change speaker under More on a paragraph opens the same menu and changes one segment. Only speakers with a name can be chosen; the list shows the ones of this recording, the longest first, and the search goes over all of them. A change is one request, and shows a toast with Undo (`useSpeakerChange`). Changing one paragraph makes a turn of its own, so the rows below it move.
- **Editing a paragraph.** The pencil or a double click. Leaving the field and Ctrl+Enter save, Esc cancels, and empty or unchanged text saves nothing. The text shows at once and goes back with an error toast if the request fails.
- **Renaming.** A click on the title. Enter and leaving the field save, Esc cancels. An empty title or one longer than 200 characters is not saved. The field is `TitleField`, also used by Rename in the [menu of a recording](overview.md#menu-of-a-recording) in the sidebar.
- **Deleting the recording.** Delete recording under More in the header, plain or sticky, asks first in `DeleteRecordingDialog`. Once deleted, the sound stops and the recording opened before it opens ([Home](home.md#which-recording-is-open)). A failure is a toast and the recording stays open. The menu of the recording in the sidebar has it too.
- **Selecting text.** A bar stands above the first selected line once the press is over, and never during an edit.
- **Staying in place.** A change of speaker can bring a turn header above a paragraph or take one away. The list scrolls by the same amount, so the paragraph whose menu was opened stays where it was on the screen, also after Undo (`useKeepRowInPlace`). Near the very top nothing can scroll, and a row out of sight is left alone.
- **Quote.** The bar over selected text has Quote, between Copy and Highlight: the selection goes into the note of the recording as a quote for each turn, and the Notes tab opens. See [Notes](notes.md#quotes-from-the-transcript).
- **Copying.** Copy on a paragraph, on the bar and Copy transcript in the header writes through `electronAPI.writeClipboard`: the main process allows only the microphone, so `navigator.clipboard` is refused. Copied says it worked. Copy transcript, between Pin and Export in the plain and the sticky header, copies the title and every turn as the Editor shows it: the title, then for each turn the speaker and the turn's start time on one line and a line per paragraph under it, an empty line between blocks (`transcriptText`). With no speech in the recording it is disabled. The backend builds the same text for the MCP server ([Transcript Text](../../services/TranscriptText.md)); fixtures shared with `transcript-fixtures.test.ts` keep the two alike.
- **Deleting a paragraph.** Delete under More acts at once, with no confirmation and no Undo.
- **Playback.** A click on the time of a turn seeks, and Play on a paragraph seeks and plays. The paragraph playing has a bar in its speaker's colour, from the first time the audio moves. The bar fills from top to bottom over a dim track as the segment plays: `usePlayingBar()` in `ui/src/media/playing-bar.ts` runs it on Web Animations for the one row playing, because the audio tells the time only about four times a second, and corrects it on a seek, a pause, another speed or a drift over 250 ms. With reduced motion it stands whole. The list does not follow the player.
- **Keyboard.** The list is one stop of Tab, which lands on the row it was last on or the first in view. Up and Down go over names, times and paragraphs; Enter on a paragraph edits it. A focused paragraph shows its bar, and Tab goes on into it. Space plays and pauses from where the audio is, not from the paragraph in focus ([Player → Space](player.md#space)).

The folder over the title, Pin in the header and Highlight on the bar of a text selection are marked with `markNotImplemented()`. The buttons of a paragraph's bar and of the header name themselves in tooltips; the header's share one (`TooltipGroup`) and show below the buttons, in the plain and the sticky header, and a disabled Copy transcript has none. Show all speakers calls `onShowAllSpeakers` with the segments of the turn or paragraph, and `EditorScreen` opens Choose a speaker for them: see [Inspector](inspector.md).

## Export

Export, in the plain and the sticky header, is a menu: Plain text, Markdown, JSON and, under a line, Export settings, which opens [that section of Settings](settings.md#export). With no speech in the recording the button is disabled. A format saves the recording to a file through the system save dialog (`useTranscriptExport`, `saveExport()` of the preload). The format is picked before the dialog because Electron does not report a file type changed in it, so the dialog offers that format only. It starts with the title as the file name, cut to 120 characters and to the 255 bytes a file system takes, and in the folder of the last export (`export-dialog-state.json`, apart from the folder of Import files). A name that does not end in the extension of the format gets it, and if that file exists the app asks before replacing it. The file is written next to its place and renamed over it, so a failed write, as on a full disk, leaves the file that was there. `transcript-export.ts` builds the format from the turns the Editor shows, in UTF-8, so speakers read as they do here, Unknown speaker N and Unassigned included. With Show speakers by on Handle, a speaker with a handle is `@handle`, and the others keep their label. Text reads as Copy transcript; Markdown has `# title`, `**Speaker** [12:34]` and a paragraph per segment; JSON has `title`, `language` and `segments` of `start`, `end`, `speaker` and `text`. Timestamps and Speaker labels off take those out, in JSON with their fields. A recording transcribed without speakers has its paragraphs alone in text and Markdown, with no speaker or time over them whatever these say, and `speaker` null in JSON. With Notes on, the note as [Copy notes](notes.md#copy-notes) writes it closes the text under Notes and the Markdown under `# Notes`, with the headings of the note one level lower there, and is `note` in JSON (null without a note), with what the editor holds, saved or not; if the note cannot be read, no file is written. Exported or Failed to export says how it went; a cancelled dialog says nothing.
