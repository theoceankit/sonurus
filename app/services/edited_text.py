"""The text a job wrote for a segment the user edited (segments.text_auto),
carried over when the segment is cut: speakers identified on the same text cut
a segment where its speaker changes, and each piece keeps the part of the
job's text its words came from. Pure functions, no database."""
from app.services import highlight_ranges


def cut(text_auto: str, words: list[str], starts: list[int]) -> list[str]:
    """text_auto cut in as many pieces as starts: the edited text's words
    (words) are cut before each of starts[1:] (places among words, rising).
    A piece takes the job's words matched to its own, and the changed or
    deleted ones between them; a cut falls before the first word of the job's
    text matched in the next piece, or at the end when there is none."""
    spans = highlight_ranges.words(text_auto)
    mapping = highlight_ranges.word_mapping([text_auto[a:b] for a, b in spans], words)
    cuts = [0]
    for start in starts[1:]:
        found = next((spans[i][0] for i, m in enumerate(mapping) if m is not None and m >= start), len(text_auto))
        cuts.append(max(found, cuts[-1]))
    cuts.append(len(text_auto))
    return [text_auto[a:b].strip() for a, b in zip(cuts, cuts[1:])]


def same_words(a: str, b: str) -> bool:
    return [a[i:j] for i, j in highlight_ranges.words(a)] == [b[i:j] for i, j in highlight_ranges.words(b)]
