---
sidebar_position: 7
---

# Inspector

The right panel of the Editor in the UI: who speaks and for how long, and the review of speakers with no name. Its tabs are Speakers and Notes, the note of the recording ([Notes](notes.md)); with the note swapped into the centre, Transcript takes the place of Notes ([The note in the centre](notes.md#the-note-in-the-centre)). `EditorScreen` keeps which tab shows, so every recording opens on Speakers, or on Transcript while the transcript is in the right panel and was in view there. The buttons of the second tab stand in the row of the tabs, left of Close inspector (`InspectorActions`).

```
EditorScreen → InspectorPanel → Inspector → TalkTime, SpeakerRow
     │              │                     → ReviewCard → VoiceClip → ClipPlayer; Candidate
     │              └ review-queue.ts, inspector.ts, clip-playback.ts
     └ SpeakerDialogs → ChooseSpeakerModal, NewSpeakerModal (speaker-search.ts, new-speaker.ts)
```

The components only draw and report. `InspectorPanel` holds the data and the state of the review, and resets it with another recording: Skip and Close are not saved anywhere.

## Without speakers

For a transcript with `diarized: false` the Speakers tab says "Speakers were not identified": no talk time, rows or review, and candidates are not asked for. Under it, for a recording with speech, Identify speakers queues the job that finds them, keeping the text ([Transcript](transcript.md#transcribe-again-identify-speakers)). Without the alignment model of the recording's language the button is off, with what is missing and Download in Settings, which opens Settings on Languages. Without the diarization model (a broken installation: it comes with the app) the button is off and the line says to reinstall Sonorus, with nothing to download.

While the recording has a job waiting or running in the queue, the tab says only "Speakers can be changed once the recording leaves the queue": no rows, review or candidates, since the job replaces the speakers. After the job failed the speakers are shown and changed as always.

## Speakers

Rows go by talk time, with Unassigned last, as it is not one person. Talk time is the sum of a speaker's segments. A name cut to fit shows whole in a tooltip, in a row, on the review card and in its candidates.

How many rows show depends on the room between talk time and the review dock, with the review open, collapsed or over. When everyone fits, everyone shows. Otherwise the panel shows as many as fit, and the last place goes to Show N more for the rest. At most eight rows show however much room there is, so nine speakers make eight rows and Show 1 more. One speaker always shows, however little room: below that the whole panel scrolls (see the review). The current speaker of an open review is always in sight, in their own place or in the last one. The rows shown stay in their places when the rest open under them.

The room is measured on a box that takes it whatever is in it (`useRowSlots()` in `InspectorPanel`), so what shows never changes what is measured, and `splitRows()` in `inspector.ts` works out the rows from it. Rows are 28 px with 2 px between them (`--size-control-md`, `--space-half`). The first measure comes before the first paint, so nothing folds when a recording opens. After that, a row that no longer fits folds away and one that fits again opens, as `Reveal` does: when the window is resized, when the dock comes or goes, and when the card grows with the text of its clip. A list opened by hand with Show N more closes again when the number of rows that fit changes.

On hover and focus a row has two buttons in place of the time: Play for the speaker's first segment, and Assign, which opens Choose a speaker for all of the speaker's segments in this recording. Unassigned has only Assign. They share one tooltip (`TooltipGroup`), which names each: Play or Pause, and Assign speaker. A click on a speaker who is under review opens the card on them.

### Highlighting a speaker

A row under the pointer or with the focus in it highlights its speaker, and so does a segment of talk time, which also names the speaker and their time in a tooltip.

The pointer has to stay on a row or a segment for 150 ms (`--delay-hover`) before its speaker lights up, so a pointer crossing the panel on its way to the buttons above highlights nobody. While a speaker is lit, and for 300 ms after (`--delay-hover-skip`), the next row or segment lights up at once, as tooltips do. The focus lights up at once, and leaving takes the highlight away at once. A row takes the pointer over the 2 px gap under it, as a segment of talk time does over the gaps beside it, so a pointer moving from one speaker to the next never falls between two and the highlight does not go out on the way. A speaker row looks hovered and shows its Play and Assign buttons with the highlight, not with the pointer alone, so the buttons wait as well; the focus shows them at once. `createHoverIntent()` in `hover-intent.ts` keeps the wait, outside React, and sets the same store. The tooltips of talk time keep their own delay. The speaker's turns in the transcript take their tone and only their bars in the player keep a colour (see [Transcript](transcript.md) and [Player](player.md)). Here their segment of talk time keeps its colour while the others fade, and their row looks hovered without its buttons. A speaker behind Show N more lights up Show N more, which stays closed. Nothing scrolls, and the review card plays no part: the speaker under review is not highlighted for being so.

`EditorScreen` holds the speaker in one store (`createKeyStore()`) and hands it to the three panels; the screen itself does not listen. A row that goes away under the pointer reports no leaving, so the highlight is cleared when its speaker is gone, when Show N more opens or closes, when the number of rows that fit changes, when the review opens or closes, when the panel closes and with another recording.

## The review

Who needs a review comes from the segments each time, so an assignment, an undo or a change in the transcript all move the card the same way (`review-queue.ts`):

- The queue is the speakers with no name and the possible matches, in the order they first speak. Unassigned is not in it, because its segments may be several voices.
- `1 of 4` is the place among all at opening; `4 left` is how many have no name yet.
- Skip goes to the next, and around after the last.
- Close collapses the card to one line, and Resume opens it on the next speaker.
- With nobody left, the dock is gone and the unknown avatar leaves the recording's row in the sidebar. Nothing is saved about this: it comes from the segments too, and for possible matches from the candidates.

The card lists the candidates and, last, More speakers, which opens Choose a speaker with the card's choice selected; the card has no search of its own. The plus beside Select speaker, named New speaker in its tooltip, which shows below it so as not to cover the length and the text of the clip, opens New speaker at once for the voice, without Choose a speaker first, on the card of a possible match too. Back or closing the window returns to the card as it was, with its choice. Create and assign is an assignment like any other: the voice leaves the review and the card goes on to the next.

The control that had the focus goes with the card once a voice leaves the review, so the focus goes on in the panel (`useFocusAfterReview()` in `InspectorPanel`). With speakers still waiting it goes to the next card, on its first candidate, or on More speakers when there are none. With the review over it goes to the row of the speaker the voice went to, a new one too, on its first button (Play, or Assign while the clip cannot play), or to Show N more when that row is behind it. A confirmed possible match goes the same way, to their own row. This holds for Assign on the card and for an assignment from Choose a speaker or New speaker opened from it: the focus waits for the window to close. It never takes the focus from where the person has moved it in the meantime, and a button of a row given the focus this way shows no tooltip (`returnFocus`).

Assign is off until a candidate is chosen, as it writes to speaker memory. It covers all the segments of the voice and shows a toast with Undo, as every change of a speaker does (`useSpeakerChange`): see `undoSpeakerAssignment` in [Data](data.md). Undo of a speaker the assignment created removes them if nothing else is theirs. The candidate mark and the percentage are what the API says; the client compares nothing with a threshold. A candidate invited to the meeting of the recording carries Invited or Maybe invited, as in Choose a speaker; the candidates and their order stay those of the voices.

A clip plays from its start to its end on its own audio element (`clip-playback.ts`), so the main player keeps its place. Starting one pauses the other. Another card, another recording or closing the panel stops the clip. With no clip the card has no player, and with no audio its Play button is off.

The player and the text are a `VoiceClip`, which a speaker's card in the Speakers window shows too ([Speakers](speakers.md)). Show text opens the clip's text inside the card. It takes at most six lines and scrolls beyond them, so the speakers above stay readable. When the card grows, the rows give way to it first, down to one speaker and Show N more. Then the text gets less room, and Skip and Assign stay where they are. In a window lower than about 740 px there is no room for that either, so the whole panel scrolls. The rule that lets only the text give way is in `VoiceClip.module.css`, under the same container query as the card's.

## Possible match

A possible match is a speaker recognized from memory with a low similarity, below 70 % (`POSSIBLE_MATCH_CEILING`), whom the user has not confirmed in this recording. The candidates of the recording say who is one (`possible_match` in `GET /transcripts/{id}/speaker-candidates`): the backend keeps the similarity from the moment the speaker was recognized, so recordings made before that have none.

The card says Possible match under the name and opens with the text of the clip shown. The speaker themselves is the first candidate, chosen already, with the similarity they were recognized with; the closest other speakers follow, as for a speaker with no name.

- Assign with the speaker themselves confirms them (`confirmPossibleMatch`): nothing moves, the speaker leaves the review of this recording, also when it is opened again, and the recording joins their voice profile (until then the backend leaves it out). A toast says Confirmed as the name, and its Undo (`unconfirmPossibleMatch`) puts them back in the review, takes the recording out of the profile again and opens the card on them.
- Another candidate, or anyone from More speakers, is an assignment like any other, with its Undo. The speaker has no segments left here, so they leave the review; Undo of the assignment brings the possible match back. Nothing remembers that the voice was not them.
- Skip and Close keep them: the next time the recording opens they wait again.

## Speaker windows

`SpeakerDialogs` lives in `EditorScreen`, because the card, a row and a turn in the transcript all ask who a speaker is, each with its own `onAssign`.

Choose a speaker has categories on the left and the search on the right, with the suggested candidate or the card's choice selected. Arrow keys move the selection and Enter assigns. A search looks at any part of a name or of a handle (a leading `@` is left out), and each row has the handle under the name. With no results it offers a new speaker with that name. Recently added is marked with `markNotImplemented()`: the API does not know when a speaker was created.

Invited to this meeting lists who was invited to the calendar event the recording is linked to ([Transcript](transcript.md)): the organizer and the attendees of its snapshot (`event` of `GET /transcripts/{id}`), each once. `invitees.ts` works out who of them is a speaker: the speaker with the invitee's email, else every named speaker with the invitee's name, case and spaces aside. An email match is a fact and gets an Invited badge; a name match is only a hint, as names need not be unique, and gets Maybe invited. The category has two sections: Invited speakers, then Not a speaker yet, the invitees no speaker matches, with their email under the name and a grey avatar. A search there looks at their names and emails too. An invited speaker carries the badge in every category. With no event linked, the category says to link one; with an event of nobody, it says so. Choosing:

- An invitee who is no speaker yet becomes one at once, with their name, their email, the least used colour and the handle the name brings (`speaker_email` of the assignment). One with an email and no name opens New speaker with the name empty, and the speaker made there gets the email.
- A speaker matched by the name only gets the invitee's email with the assignment, from any category (`emailToAttach()`).
- Undo of the assignment takes that email back (`added_email`), as it removes a speaker the assignment created.

Invitees change nothing in recognition: they are not candidates by voice, and `resolve()` never sees them.

New speaker takes the name from the search, and opened from the plus on the card it starts empty. Its colour starts as the least used and gray is not offered, as it stands for an unknown speaker and the API keeps five colours. Names need not be unique, so a repeated one only gets a note. Back returns to where the window was opened from: Choose a speaker, or the card. The avatar stands on the left of a single column: Name and Handle. The avatar is a button that opens the Avatar window, as in a speaker's card, for the photo and the colour, and takes a picture dropped on it. Handle shows the one the name brings as it is typed (`GET /speakers/handle-suggestion`), numbered if another speaker has it; nothing is sent for it, and the backend makes the same. A handle typed instead turns lowercase without a leading `@` and goes with the new speaker (`speaker_handle`); emptied, the field goes back to the one from the name. A handle that is not one or is taken is said under the field and keeps Create and assign off, and a refusal of the backend shows there too. A photo and a colour chosen there (`AvatarModal`) show in the avatar and stays in the window until Create and assign; once the assignment has made the speaker, `useSpeakerChange()` uploads it to the new id. The speaker stays if the photo fails, and a toast says the photo was not saved. Undo of the assignment deletes the new speaker and their photo with them. The Speakers window opens the same window to create a speaker alone ([Speakers](speakers.md)).

## Stories

Screens / Editor / Inspector has a story for each state of the panel, and Whole Review for going through every case on Design review. Only No Name has one speaker to review on Weekly product sync, Possible Matches has the three recognized speakers to confirm as well (fixture board `possibleMatches`). The steps of that review have a story each, on the same fixture: Review with a row hovered, Possible Match Open with Oliver Grant's card open, Review Closed, Choose Speaker, Choose Speaker No Results, New Speaker and New Speaker From Review, the window opened from the plus on the card; Done shows the toast after an assignment. Screens / Editor / Inspector / Room for the rows shows the panel at several heights with 2, 6 and 15 speakers, a long clip and a review over; Fifteen Speakers there is the whole Editor in a frame to resize by its corner.

A row's buttons on hover are not on the boards: they keep what the old panel could do.
