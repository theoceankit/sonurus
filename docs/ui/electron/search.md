---
sidebar_position: 14
---

# Search

The search of the title bar (`ui/src/search/`): recordings found by the text of their transcript, their title and their note, filtered by speaker and date, and the place of a match opened in the editor. The backend side, the index and the query language are in [Search Service](../../services/SearchService.md); the route in [API endpoints](../../api/endpoints.md#get-search).

## The field and the panel

The field in the middle of the title bar is `TitlebarSearch`, which `EditorScreen` gives to `Titlebar` as its `search`. A click in it, the focus coming to it, typing in it, or Ctrl K (⌘K on macOS) from anywhere in the main window opens the panel. The shortcut goes by the key's place, so it works on any layout (`isSearchShortcut()` in `search-keys.ts`); it is heard on the window on the way down, a text field in focus included, and not while a modal window is open.

The panel (`SearchPanel`, a Radix Popover) opens over the field and grows out of it, as in Slack: its own field is at its top and stands exactly where the field of the title bar was, wider (`--size-search-panel`) and centred on it, with the focus in it and the caret at the end of the query. Under it, past a line, come the filters, the speakers the query names, and the results, which scroll under the filters up to `--size-search-results`. No line divides the filters from the results; the chips have as much room above them as below. The editor stays where it is under the panel. The panel lies over the title bar, which drags the window, and is wider than the field there, so it is `no-drag` itself: otherwise the pointer would drag the window under its far ends, its field's clear button among them.

The panel closes on Escape, on a press outside it, and when a match is opened. A press in the field of the title bar, which is under the panel, is not outside. Escape closes the panel and gives the focus back to the field of the title bar without opening it again; a second Escape there clears the query, as in any filled search field. A press outside closes the panel and leaves the focus where the press put it, or on nothing: one click away from the search is enough for the field of the title bar to lose the focus too. The panel's own field leaves Escape to the panel (`clearOnEscape={false}`), and a filter's menu open in the panel takes the first Escape for itself. The query and the filters stay after the panel closes, until they are cleared: opening the panel again shows the same search.

## The query

What is typed is sent after typing rests for `--delay-search` (250 ms), from two characters, as the backend takes it. Under two characters, with a speaker or a date chosen, the panel shows the recordings they keep (see [Results](#results)); with neither, it says what can be searched, transcripts, titles and notes, and that @ filters by speaker, and nothing is asked for. That line, and Searching… while the first answer is on its way, read as a hint: in the middle of the panel, in the body font and the secondary colour, and not picked up by a drag that selects text. While a new query is on its way, the results of the last one stay.

`useSearch()` in `ui/src/api/queries.ts` reads `GET /search` a page of 20 recordings at a time (`useInfiniteQuery`); without words it sends an empty query and no order. It asks only while the panel is open, and its answers are stale at once, so opening the panel again asks again, after whatever was edited meanwhile; no edit in the app has to tell the search.

## Results

Recordings with matches, most relevant first or newest first (see [Order](#order)), each with its title, the number of its matches, its date and its length (`SearchResult`), over its first three matches (`SearchHit`), then how many more it has. A match shows the text around it, up to two lines, the matched words in the text's own colour and weight, stronger than the rest: no colour of their own, so they do not look like a highlight in the transcript or a speaker's colour. A segment shows its speaker's avatar and name, as the transcript does (Unknown speaker, Unassigned), and when it starts; a match in the title or in the note says Title or Note.

Without words, with a speaker or a date, the results are the recordings the filters keep, newest first: those the speaker speaks in, those of the days. Each is one row with its title, date and length, no count and no matches, an option of the list as a match is; it opens the recording as from the sidebar. Nothing found says No recordings match the filters, with Clear filters.

The next recordings are asked for as the list scrolls near its end (a scroll handler: neither jsdom nor a hidden window has an IntersectionObserver). Loading more says so at the end of the list; a failure there is a line with Retry, and the recordings already shown stay.

The panel also says, in place of the results: that it is searching, for the first answer; that nothing was found, with Clear filters while a filter is on, both in the middle of the panel as the hint before them; the backend's own words when it refuses the query or a filter (`400`); that the backend does not answer, with Retry.

`search-state.ts` works out all of this from the query and the answers, so it is tested without a screen: `panelState()`, `panelRecording()` (dates and times written as the app writes them), `optionKeys()` (the hits, or a recording shown without any), `dateRange()`, `moveActive()`.

## Filters

Two chips (`FilterChip`) under the field. A chip with nothing chosen says what it filters by; with a choice it shows the choice, and a button with a cross takes it off. Filters go with the query, or stand alone without one: a speaker or a date alone lists their recordings (see [Results](#results)).

- **Speaker.** Its menu (`SpeakerFilterMenu`) lists the speakers with a name, found by a word of the name or by the handle, the focus staying in its own field. One speaker at a time, sent as their handle. The speakers the answer names, those whose name or handle starts with a word of the query, show under the chips after With, while no speaker is chosen: one click makes them the filter.
- **Speaker by @.** As in Slack, a word of the panel's field that starts with `@`, the caret in it past the `@`, offers the speakers with a name it fits, by a word of the name or the handle, as the Speaker menu does, one whose handle it is exactly first (`mention.ts`: `mentionAt()`, `mentionSpeakers()`). They stand in place of the results and of the speakers after With (`SpeakerMentionList`), the focus staying in the field; the first is active. Enter, Tab or a click makes the active one the Speaker filter, in place of any chosen before, and takes the `@` word out of the text (`withoutMention()`), the caret where it began. While they are offered the `@` word is not sent with the query; one that fits no speaker is a word as any other. A handle written out in full and followed by a space, typed through or pasted, is the speaker at once (`completedHandle()`, the case aside), and an `@` no speaker has stays text. Backspace in the empty field takes the speaker off.
- **Date.** Its menu (`DateFilterMenu`) has a range of one's own at the top: From and To (`DateField`), each opening a calendar under them (`Calendar`). The first click on the calendar sets From and goes on to To, the second sets To and closes it; a day before From starts the range again from that day. The ends are filled circles and a band joins them; while To is picked, the band follows the pointer to the day under it, which is ringed and filled with the band, its number still regular until it is clicked. Either end may stay open. Apply, at the bottom, takes the range once it has a day. Under the range, Today, Last 7 days, Last 30 days and This year are taken at once. All are local days, both ends included, up to today as the client says it is. A range with From after To, as one kept from before could be, cannot be applied and says why.

Dates are written as the app writes them everywhere, 4 Oct 2026, whatever the system's locale; only the first day of the week can come from it: the calendar starts the week on the day of the setting First day of week ([Settings](settings.md#general)), which by default is the locale's (`firstDayOfWeek()`), Monday when it says nothing. The browser's own date input is not used: its picker and format are the system's.

## Order

At the far end of the row of chips, the order of the recordings: Relevant, the most relevant first, or Newest, the newest first, picked from its menu. It is quieter than a chip, as it filters nothing. It is Relevant when the app starts; a choice then stays as the query and the filters do, after the panel closes, until the app starts again, and Clear filters leaves it. It goes with the query as `sort`, so another order is another search, read again from its first page. Without words it is not shown, as the recordings come newest first and there is nothing to weigh; the choice stays for the next words. What relevance weighs is in [Search Service](../../services/SearchService.md#relevance); the matches of a recording come in its own order either way.

## The keyboard

The panel's field is a combobox over the results' listbox. Up and down move the active match (or recording, without words), which scrolls into view and is read through `aria-activedescendant`; from none, down goes to the first and up to the last, and neither goes past the ends. Enter opens the active match, or the first. Tab goes from the field to the chips and the order. While an `@` offers speakers, up and down move over them instead, Enter and Tab pick the active one, and Escape puts them away (until another `@` word), leaving the panel open: the panel's `onEscapeKeyDown` keeps it, as Radix hears Escape on the document before the field does. The pointer over a match makes it the active one.

## Opening a match

`TitlebarSearch` hands the match to `EditorScreen` as a `SearchTarget`: its recording, and a segment's start or a note block's place (`block` of the answer). The recording opens as from the sidebar, so Back and Forward go through it; the same recording adds no step. `useSearchJump()` (`screens/Editor/search-jump.ts`) then waits for the place, up to five seconds, as the transcript loads and as the note's editor loads the first time:

- **A segment.** Its paragraph scrolls to the middle of the transcript and takes the focus, so the arrows and Space go on from there. A turn off screen counts with an estimated height until it is drawn, so the scroll is taken again two frames later. The player goes to the segment's start and does not play: `seekOnceLoaded()` waits for the audio of a recording just opened ([Player](player.md#playback)).
- **A block of the note.** The Notes tab opens, with the right panel shown if it was closed or gave way to the sidebar, as for a quote; with the note in the centre it shows there. A segment, with the note in the centre, opens the Transcript tab of the right panel the same way. The block is the one at that place among the note's non-empty text blocks (paragraphs, headings, code blocks, those of lists and quotes), as the index counts them.
- **The title.** The recording opens, and nothing more.

The place found is marked for `--duration-located` (1.2 s) with a ring and a tint of the accent. A paragraph of the transcript takes the mark as an attribute and lets it go fading as hover does. A block of the note gets a box of its own laid under its text, in the editor's wrapper, which scrolls with the note, and placed again on every frame while it shows, as the note's panel may still settle: the editor draws its document again when anything inside it changes, an attribute included, and would take a mark on the block away at once. It is not the highlight of a speaker, which tints a turn in the speaker's colour, nor a mark in the text. A jump is taken once: coming back to the recording later with Back shows it as it was left.

## What is not found

The index holds saved transcripts: a recording in progress and a job of the queue are not found until their transcript is saved. Settings are not searched, and the open recording has no find of its own.
