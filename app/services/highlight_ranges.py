"""Highlights of a transcript as runs of words, the rules of the editor's marker.

A word is a run of characters other than white space; words are numbered
through the whole transcript in reading order (segments by start), and a
highlight is the run of words first..last with an optional comment. The
highlights of a transcript never overlap and never touch: two with no word
between them are one. ui/src/screens/Editor/highlight-selection.ts splits
words the same way; tests/fixtures/highlights keeps the two alike.

Pure: TranscriptStorageService reads and writes the spans.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass

# White space of Python's str.isspace() and of JavaScript's \s together, so
# both split a text into the same words.
_WHITE = "\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_WORD = re.compile(f"[^{_WHITE}]+")


@dataclass(frozen=True)
class Span:
    """A highlight: its id (None until it is stored), the first and last word
    it covers, its comment."""
    id: int | None
    first: int
    last: int
    comment: str | None


def words(text: str) -> list[tuple[int, int]]:
    """The words of a text as [start, end) offsets of characters."""
    return [match.span() for match in _WORD.finditer(text)]


def _check(first: int, last: int) -> None:
    if first < 0 or last < first:
        raise ValueError(f"Not a run of words: {first}..{last}")


def _joined(comments) -> str | None:
    """Comments of merged highlights, in reading order, an empty line between."""
    kept = [comment for comment in comments if comment]
    return "\n\n".join(kept) if kept else None


def normalize(spans: list[Span]) -> list[Span]:
    """In reading order, with highlights that overlap or touch merged into the
    first of them: its id, the comments joined."""
    merged: list[list[Span]] = []
    for span in sorted(spans, key=lambda s: (s.first, s.last)):
        if merged and span.first <= max(s.last for s in merged[-1]) + 1:
            merged[-1].append(span)
        else:
            merged.append([span])
    result = []
    for group in merged:
        head = group[0]
        result.append(Span(head.id, head.first, max(s.last for s in group), _joined(s.comment for s in group)))
    return result


def add(spans: list[Span], first: int, last: int) -> tuple[list[Span], int | None]:
    """Highlight the words first..last. Returns the highlights and the id of
    the one that now covers them, None when it is new."""
    _check(first, last)
    spans = normalize(spans)
    touched = [s for s in spans if s.last >= first - 1 and s.first <= last + 1]
    rest = [s for s in spans if s not in touched]
    if not touched:
        return normalize(rest + [Span(None, first, last, None)]), None
    head = touched[0]
    merged = Span(head.id, min(first, head.first), max(last, touched[-1].last), _joined(s.comment for s in touched))
    return normalize(rest + [merged]), head.id


def remove(spans: list[Span], first: int, last: int) -> list[Span]:
    """Take the words first..last out of the highlights. What is left of one
    keeps its id and comment in its first part; another part is a new
    highlight without one; a highlight with nothing left is gone."""
    _check(first, last)
    result = []
    for span in normalize(spans):
        if span.last < first or span.first > last:
            result.append(span)
            continue
        parts = [(span.first, first - 1), (last + 1, span.last)]
        parts = [(a, b) for a, b in parts if a <= b]
        for i, (a, b) in enumerate(parts):
            result.append(Span(span.id, a, b, span.comment) if i == 0 else Span(None, a, b, None))
    return normalize(result)


def word_mapping(old: list[str], new: list[str]) -> list[int | None]:
    """For each old word, its place among the new words, or None when it was
    changed or deleted: only words in runs left as they were keep a place."""
    mapping: list[int | None] = [None] * len(old)
    matcher = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for a, b, size in matcher.get_matching_blocks():
        for k in range(size):
            mapping[a + k] = b + k
    return mapping


def remap(spans: list[Span], mapping: list[int | None]) -> list[Span]:
    """Carry the highlights over to new words (mapping: old word → new word or
    None). Changed and deleted words lose their highlight; a highlight broken
    in parts is cut as by remove(); one with no words left is gone."""
    result = []
    for span in spans:
        placed = sorted(m for m in mapping[span.first:span.last + 1] if m is not None)
        runs: list[list[int]] = []
        for index in placed:
            if runs and index == runs[-1][-1] + 1:
                runs[-1].append(index)
            else:
                runs.append([index])
        for i, run in enumerate(runs):
            result.append(Span(span.id, run[0], run[-1], span.comment) if i == 0 else Span(None, run[0], run[-1], None))
    return normalize(result)


def marked_texts(texts: dict[float, str], highlights: list[dict]) -> dict[float, str]:
    """The texts of segments (by start) with their highlighted words between
    == and ==, and a highlight's comment as " [comment: …]" (on one line)
    after its last piece, for tools that read a transcript as text.
    highlights: as TranscriptStorageService.highlights() gives them."""
    marks: dict[float, list[tuple[int, int, str | None]]] = {}
    for highlight in highlights:
        pieces = highlight["pieces"]
        for i, piece in enumerate(pieces):
            comment = highlight["comment"] if i == len(pieces) - 1 else None
            marks.setdefault(piece["segment_start"], []).append((piece["first_word"], piece["last_word"], comment))
    result = dict(texts)
    for start, found in marks.items():
        text = texts.get(start)
        if text is None:
            continue
        spans = words(text)
        # From the end, so the offsets before stay right.
        for first, last, comment in sorted(found, reverse=True):
            a, b = spans[first][0], spans[last][1]
            note = f" [comment: {' '.join(comment.split())}]" if comment else ""
            text = f"{text[:a]}=={text[a:b]}=={note}{text[b:]}"
        result[start] = text
    return result
