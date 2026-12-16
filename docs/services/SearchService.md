---
sidebar_position: 16
---

# Search Service

`SearchService` (`app/services/search_service.py`) finds recordings by the text of their segments, their title and their note. It serves `GET /search` ([API](../api/endpoints.md#get-search)), which the MCP server's search tool and the app's search use. It only reads: the index it searches is kept by `TranscriptStorageService` ([Search index](TranscriptStorageService.md#search-index)).

The route makes one per request from the API's `TranscriptStorageService` (for the database path) and `SpeakerMemoryService` (for speakers' names and handles).

---

## Query language

`app/services/search_query.py` turns the user's query into an FTS5 expression (`parse_query() → ParsedQuery(match, words, exact)`):

- A word becomes `"word"*`: found by its beginning, and quoted so that no character in it (`*`, `^`, `:`, `-`, `+`) is FTS5 syntax. A word with a sign inside (`из-за`, `year's`) is split by the tokenizer into a phrase.
- `"a phrase"` becomes `"a phrase"`, found word for word, with no prefix.
- `AND`, `OR`, `NOT` in capitals and parentheses pass through; anything else is a word, `or` and `not` included. Operands side by side are joined by `AND`. FTS5 binds `NOT` tighter than `AND`, and `AND` tighter than `OR`.
- Ё becomes Е, as in the index.
- A word of signs only is left out.

What FTS5 would refuse is refused first, with `SearchQueryError` and a message of one line, "what is wrong: what to do": an empty query or one shorter than two characters, an unclosed quote, empty quotes, unbalanced or empty parentheses, an operator without words on both sides (which is also how a query of `NOT` only is refused: FTS5's `NOT` takes two operands).

`words` are the words the query looks for (not those after `NOT`, nor in a group after `NOT`), lowercased with Ё as Е; they pick the speakers of the answer.

`exact` is the same expression with every word whole, `"word"` instead of `"word"*`, operators, groups and phrases as they are; `None` for a query of phrases only, where nothing is found by its beginning. A row found by `match` and not by `exact` is a hit whose words are found only as the beginning of longer ones: `кот` in `который`, but also `бюджет` in `бюджета`. Relevance weighs such a hit at half.

---

## `filters(speaker, date_from, date_to) → (speaker_id, from, to)`

Checks the filters of a search, and of any list of recordings by them (the MCP tool `list_recordings`): the speaker by handle (`speaker_id()`), the dates as `YYYY-MM-DD`, and from not after to. Raises `SearchRefused` with the messages below. `speaker_id(speaker)` gives the speaker with a handle, a leading `@` and the case aside, or `None`; `handle_of()` writes a handle as given as `@handle`.

## `search(q, speaker=None, date_from=None, date_to=None, recording_id=None, limit=20, offset=0, hits_per_recording=3, sort="relevance") → dict`

Returns the body of `GET /search`. Raises `SearchQueryError` or `SearchRefused` (an unknown handle, a wrong date, `from` after `to`, a `sort` other than `relevance` and `newest`) for `400`, `RecordingNotFound` for `404`.

1. **Recordings with hits.** One query over the three index tables (`UNION ALL` of the matches of segments, titles and notes) counts the hits of every recording, filtered by the date of the recording (`substr(RECORDED_AT, 1, 10)`, where `RECORDED_AT` is `COALESCE(started_at, created_at)`: when a live recording started, otherwise when its transcript was saved), recording and speaker (segments of the speaker only; a title or note only in a recording with a segment of the speaker), newest first by that date, then `id`. The `created_at` of a recording in the answer is that date. Its counts give `hit_count`, `total_hits` and `total_recordings`. By relevance, the same query also sums the weight of each recording's hits, and the recordings are sorted by their [relevance](#relevance), most relevant first; equal scores keep the order by date. With `recording_id` there is one recording, and `sort` changes nothing.
2. **The page.** `limit` recordings from `offset`; with `recording_id`, that one recording, and `offset` applies to its hits.
3. **Hits.** One more query reads the first `hits_per_recording` hits (from `offset` with `recording_id`) of each recording on the page in the recording's order (title, segments by `start`, note blocks by position), each with FTS5's `highlight()` for the match positions.
4. **Snippets.** `highlight()` marks the matches in the indexed text; the positions apply as they are to the text as written, which has the same length. A text over 30 words is cut to 30 words starting up to 10 words before the first match, with `…` where it was cut, and the positions moved with it.
5. **Speakers.** Named speakers whose display name has a word, or whose handle, starts with one of `words` (both lowercased, Ё as Е), sorted by name, at most 10.

### Relevance

BM25 over whole recordings, not over segments: FTS5's own `bm25()` scores a single segment of a few words, and its scores of segments, titles and blocks of notes are not comparable.

- **Weight of the hits.** A hit in a segment weighs 1 (`SEGMENT_WEIGHT`), in a block of the note 2 (`NOTE_WEIGHT`: the user wrote it), in the title 5 (`TITLE_WEIGHT`). A hit not found by `exact`, its words only the beginning of longer ones, weighs half of that (`BEGINNING_WEIGHT`). Those hits are found by one more query, `(match) NOT (exact)`, with the same filters, and give back the other half: only they are joined to `segments`, not every hit. A query of phrases only has no such query.
- **Length.** The span of the ids of the recording's segments, `MAX(id) − MIN(id) + 1`, two steps of the index each: `save()` writes the segments of a recording together, so the span is their number, more by any segment deleted since. The average is the number of segments over the number of recordings of the library.
- **Score.** `relevance(w, length, average) = w·(K1 + 1) / (w + K1·(1 − B + B·length/average))`, `K1` 1.2 and `B` 0.75: each hit adds less than the one before, so forty mentions in a long meeting do not bury a short one about the subject, and a long recording needs more hits than a short one for the same score. Rarity of a word is not counted. The score is rounded to 9 places, so that equal scores are equal.

A segment hit carries its speaker's id, display name and handle from `SpeakerMemoryService`; a segment of no speaker is `unassigned`. A note hit carries `block`, the place of its block among the note's non-empty text blocks (`search_notes.block`, as `note_blocks()` counts them).

### Speed

A match is joined to `segments` for its recording, the main cost of a common word. Two things keep it down:

- The joins are written `CROSS JOIN` so SQLite reads the index first: from `segments` first, it would run the full-text query once per segment.
- The segments of a recording are inserted together by `save()`, so their ids, the rowids of `search_segments`, lie in a narrow range. The hits of a page, and every query with `recording_id`, pass the range from the first to the last segment of the page (`rowid BETWEEN`) and FTS5 reads only it. Transcripts are mostly saved in the order they were recorded, so the newest recordings have the newest ids and the range of a page newest first is narrow too. A page by relevance is spread over the library, so a match is also checked against the range of each recording of the page, a cheap test on the rowid, before it is joined to `segments`. The ranges only narrow the reading; the recording is still checked by its id. One FTS5 query per recording would be slower: each builds the list of a word found by its beginning again.

`tests/test_search_speed.py` (`SONORUS_PERF=1`) builds 1000 one-hour recordings (600,000 segments) from a vocabulary of 60 words, so that a common word is in about one segment of five, and requires every kind of query to answer in under 200 ms in either order. Newest first, most take 5–80 ms, an `OR`/`NOT` query of common words about 115 ms. By relevance, which reads every hit's weight and a page spread over the library, most take 10–120 ms, the `OR`/`NOT` query about 175 ms and a common word found only by its beginning (`проек`) about 180 ms.

## `recordings(speaker=None, date_from=None, date_to=None, limit=20, offset=0) → dict`

The recordings the filters keep, without a query, as `GET /search` answers when it is given filters and no query of two characters. Checks the filters with `filters()` and raises `SearchRefused` as `search()` does. One query over `transcriptions`, with the same conditions as the recordings with hits of `search()` (the date of `RECORDED_AT`, a segment of the speaker), newest first, then `id`. The answer has the form of `search()`: `limit` recordings from `offset`, each with its title, date and length, `hit_count` 0 and no hits; `total_recordings` counts them all, `total_hits` is 0 and `speakers` empty. The MCP tools do not use it: their search needs a query, and `list_recordings` lists recordings by the speakers it reads from the storage.
