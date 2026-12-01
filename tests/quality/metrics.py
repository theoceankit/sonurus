"""Transcript quality metrics against a reference: WER, speaker mapping and
accuracy, missed and short utterances, unassigned, mixed, empty and long
segments, speaker recognition across files.

Pure Python + numpy/scipy (both in requirements-test.txt), no ML libraries:
the quality tests (tests/quality/) and the e2e UI test use the same functions.
"""
import math
import re
from dataclasses import dataclass, field

import numpy as np
from scipy.optimize import linear_sum_assignment

# Hesitations and backchannels: AMI transcribes them, Whisper mostly drops them.
# Removed on both sides so they count neither as errors nor as words.
FILLERS = frozenset({
    "um", "umm", "uh", "uhm", "uhh", "er", "erm", "ah", "eh", "oh", "hmm", "hm",
    "mm", "mmm", "huh",
})

_TOKEN = re.compile(r"[a-z0-9]+(?:'[a-z0-9]+)*")
_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}\b)")
_DECIMAL = re.compile(r"(\d)\.(\d)")

_ONES = ("zero one two three four five six seven eight nine ten eleven twelve thirteen "
         "fourteen fifteen sixteen seventeen eighteen nineteen").split()
_TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def _spell(n: int) -> list[str]:
    """Spoken English words of 0 ≤ n < 1 000 000, without "and" (AMI style)."""
    if n < 20:
        return [_ONES[n]]
    if n < 100:
        return [_TENS[n // 10]] + (_spell(n % 10) if n % 10 else [])
    if n < 1000:
        return [_ONES[n // 100], "hundred"] + (_spell(n % 100) if n % 100 else [])
    return _spell(n // 1000) + ["thousand"] + (_spell(n % 1000) if n % 1000 else [])


_ANY_TOKEN = re.compile(r"[^\W_]+(?:['’ʼ][^\W_]+)*")


def normalize(text: str, language: str = "en") -> list[str]:
    """Lowercase words without punctuation and fillers; hyphens split words;
    numbers written as digits are spelled out, as the AMI reference has them.
    Another language (the padded set's Russian and Ukrainian) keeps the words
    of any script, apostrophes inside them and numbers as digits."""
    if language != "en":
        return _ANY_TOKEN.findall(text.lower().replace("-", " "))
    text = _THOUSANDS.sub("", text.lower().replace("%", " percent"))
    text = _DECIMAL.sub(r"\1 point \2", text.replace("-", " "))
    words = []
    for w in _TOKEN.findall(text):
        words += _spell(int(w)) if w.isdigit() and int(w) < 1_000_000 else [w]
    return [w for w in words if w not in FILLERS]


@dataclass(frozen=True)
class Word:
    text: str
    start: float
    end: float
    speaker: str | None


# ── WER ──────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class WerResult:
    substitutions: int
    deletions: int
    insertions: int
    ref_words: int

    @property
    def errors(self) -> int:
        return self.substitutions + self.deletions + self.insertions

    @property
    def wer(self) -> float:
        return self.errors / self.ref_words if self.ref_words else float(self.errors > 0)


def align(ref: list[str], hyp: list[str]) -> list[tuple[str, int | None, int | None]]:
    """Levenshtein alignment: (op, ref_index, hyp_index), op in equal/substitute/delete/insert."""
    n, m = len(ref), len(hyp)
    d = np.zeros((n + 1, m + 1), dtype=np.int32)
    d[:, 0] = np.arange(n + 1)
    d[0, :] = np.arange(m + 1)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            d[i, j] = min(d[i - 1, j - 1] + cost, d[i - 1, j] + 1, d[i, j - 1] + 1)
    pairs = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i, j] == d[i - 1, j - 1] + (ref[i - 1] != hyp[j - 1]):
            pairs.append(("equal" if ref[i - 1] == hyp[j - 1] else "substitute", i - 1, j - 1))
            i, j = i - 1, j - 1
        elif i > 0 and d[i, j] == d[i - 1, j] + 1:
            pairs.append(("delete", i - 1, None))
            i -= 1
        else:
            pairs.append(("insert", None, j - 1))
            j -= 1
    return pairs[::-1]


def wer(ref: list[str], hyp: list[str]) -> WerResult:
    ops = [op for op, _, _ in align(ref, hyp)]
    return WerResult(ops.count("substitute"), ops.count("delete"), ops.count("insert"), len(ref))


# ── speakers ─────────────────────────────────────────────────────────────────

def _overlap(a0, a1, b0, b1) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def map_speakers(ref_turns, hyp_turns) -> dict[str, str | None]:
    """One-to-one hyp → ref speaker mapping maximising overlapping time.

    Turns are (speaker, start, end). A hyp speaker left without a partner
    (more hyp than ref speakers, or no overlap) maps to None.
    """
    ref_ids = sorted({s for s, _, _ in ref_turns})
    hyp_ids = sorted({s for s, _, _ in hyp_turns})
    cost = np.zeros((len(hyp_ids), len(ref_ids)))
    for hs, h0, h1 in hyp_turns:
        for rs, r0, r1 in ref_turns:
            cost[hyp_ids.index(hs), ref_ids.index(rs)] -= _overlap(h0, h1, r0, r1)
    mapping = {h: None for h in hyp_ids}
    for hi, ri in zip(*linear_sum_assignment(cost)):
        if cost[hi, ri] < 0:
            mapping[hyp_ids[hi]] = ref_ids[ri]
    return mapping


def turns(words: list[Word]) -> list[tuple[str, float, float]]:
    return [(w.speaker, w.start, w.end) for w in words if w.speaker is not None]


def speaker_accuracy(ref: list[Word], hyp: list[Word], mapping: dict) -> float:
    """Share of aligned word pairs (equal or substituted) with the right speaker."""
    pairs = [(i, j) for op, i, j in align([w.text for w in ref], [w.text for w in hyp])
             if op in ("equal", "substitute")]
    if not pairs:
        return 0.0
    right = sum(1 for i, j in pairs if mapping.get(hyp[j].speaker) == ref[i].speaker)
    return right / len(pairs)


def segment_words(segments) -> list[Word]:
    """Words of (speaker, start, end, text) segments; times spread evenly over the words."""
    out = []
    for speaker, start, end, text in segments:
        words = normalize(text)
        step = (end - start) / len(words) if words else 0
        out += [Word(w, start + k * step, start + (k + 1) * step, speaker) for k, w in enumerate(words)]
    return out


def ref_words(reference: list[dict]) -> list[Word]:
    """Reference JSON words ({word, start, end, speaker}) → normalised Words."""
    out = []
    for r in reference:
        out += [Word(w, r["start"], r["end"], r["speaker"]) for w in normalize(r["word"])]
    return out


# ── utterances ───────────────────────────────────────────────────────────────

@dataclass
class Utterance:
    speaker: str
    words: list[Word] = field(default_factory=list)

    @property
    def start(self) -> float:
        return self.words[0].start

    @property
    def end(self) -> float:
        return self.words[-1].end


def utterances(words: list[Word], max_gap: float = 1.0) -> list[Utterance]:
    """Runs of one speaker's words in time order; a pause longer than max_gap
    or a word of another speaker starts a new utterance."""
    out: list[Utterance] = []
    for w in sorted(words, key=lambda w: w.start):
        if not out or out[-1].speaker != w.speaker or w.start - out[-1].end > max_gap:
            out.append(Utterance(w.speaker))
        out[-1].words.append(w)
    return out


def missed_utterances(ref: list[Word], hyp: list[Word], utts: list[Utterance], found_share: float = 0.5):
    """Reference utterances of which less than found_share of the words were recognised."""
    found = {i for op, i, _ in align([w.text for w in ref], [w.text for w in hyp]) if op == "equal"}
    index = {id(w): k for k, w in enumerate(ref)}
    return [u for u in utts
            if sum(index[id(w)] in found for w in u.words) < found_share * len(u.words)]


def overlaps_other(utt: Utterance, ref: list[Word]) -> bool:
    """Whether a word of another speaker overlaps the utterance in time."""
    return any(w.speaker != utt.speaker and w.start < utt.end and w.end > utt.start for w in ref)


def short_utterance_speakers(ref: list[Word], hyp: list[Word], mapping: dict, utts: list[Utterance],
                             max_words: int = 2, over_others: bool = False) -> tuple[int, int]:
    """(right, found) over reference utterances of at most max_words words;
    with over_others only those overlapping another person's word in time.

    found: utterances with at least one word recognised (aligned as equal);
    right: those of them whose every recognised word is under the hyp speaker
    mapped to this person. Mostly backchannels and interjections over
    someone else's speech, which the speaker-words share barely contains.
    """
    pair = {i: j for op, i, j in align([w.text for w in ref], [w.text for w in hyp]) if op == "equal"}
    index = {id(w): k for k, w in enumerate(ref)}
    right = found = 0
    for u in utts:
        if len(u.words) > max_words or (over_others and not overlaps_other(u, ref)):
            continue
        hits = [hyp[pair[index[id(w)]]] for w in u.words if index[id(w)] in pair]
        if hits:
            found += 1
            right += all(mapping.get(h.speaker) == u.speaker for h in hits)
    return right, found


# ── segments ─────────────────────────────────────────────────────────────────

def unassigned_segments(segments) -> tuple[int, float]:
    """(count, seconds) of (speaker, start, end, text) segments without a speaker (None)."""
    gone = [(start, end) for speaker, start, end, _ in segments if speaker is None]
    return len(gone), float(sum(end - start for start, end in gone))


@dataclass(frozen=True)
class Mixed:
    segments: int        # all segments
    mixed: int           # segments with recognised words of 2+ reference speakers
    minority_words: int  # in those, words not of the segment's main reference speaker


def mixed_segments(ref: list[Word], segments) -> Mixed:
    """Segments ((speaker, start, end, text)) whose words, aligned with the
    reference, belong to more than one reference speaker. Only words aligned
    as equal count: a substitution or an insertion says nothing about who spoke."""
    hyp, owner = [], []
    for k, seg in enumerate(segments):
        words = segment_words([seg])
        hyp += words
        owner += [k] * len(words)
    by_segment: dict[int, dict[str, int]] = {}
    for op, i, j in align([w.text for w in ref], [w.text for w in hyp]):
        if op == "equal":
            counts = by_segment.setdefault(owner[j], {})
            counts[ref[i].speaker] = counts.get(ref[i].speaker, 0) + 1
    mixed = [c for c in by_segment.values() if len(c) > 1]
    return Mixed(len(segments), len(mixed), sum(sum(c.values()) - max(c.values()) for c in mixed))


@dataclass(frozen=True)
class Shape:
    segments: int
    no_words: int    # no word with a time (alignment gave none)
    empty_text: int  # blank text
    long: int        # longer than long_seconds


def segment_shape(segments: list[dict], long_seconds: float = 15.0) -> Shape:
    """Counts over the pipeline's result segments (WhisperX dicts: start, end, text, words)."""
    return Shape(
        len(segments),
        sum(not any("start" in w for w in s.get("words") or []) for s in segments),
        sum(not (s.get("text") or "").strip() for s in segments),
        sum(s["end"] - s["start"] > long_seconds for s in segments),
    )


# ── audio and embeddings ─────────────────────────────────────────────────────

def rms_dbfs(samples) -> float:
    rms = float(np.sqrt(np.mean(np.square(np.asarray(samples, dtype=np.float64))))) if len(samples) else 0.0
    return 20 * math.log10(rms) if rms > 0 else -math.inf


def cosine(a, b) -> float:
    a, b = np.asarray(a, dtype=np.float64).ravel(), np.asarray(b, dtype=np.float64).ravel()
    return float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b)))


@dataclass(frozen=True)
class Recognition:
    correct: int  # matched to the right named speaker
    wrong: int    # matched to another named speaker
    new: int      # not matched, though this person is named


def recognition(hyp_to_ref: dict, hyp_to_known: dict) -> Recognition:
    """hyp_to_ref: who each hyp speaker really is; hyp_to_known: whom memory matched (None = nobody).

    Hyp speakers without a reference partner are left out.
    """
    correct = wrong = new = 0
    for hyp, ref in hyp_to_ref.items():
        if ref is None:
            continue
        known = hyp_to_known.get(hyp)
        if known is None:
            new += 1
        elif known == ref:
            correct += 1
        else:
            wrong += 1
    return Recognition(correct, wrong, new)


def estimate_lag(source, recording, sample_rate: int, max_lag: float = 1.0) -> float:
    """Seconds by which `recording` is late against `source` (negative: it started late
    and misses the beginning). Cross-correlation of a stretch from the middle."""
    from scipy.signal import correlate

    m = int(max_lag * sample_rate)
    src = np.asarray(source, dtype=np.float64)
    rec = np.asarray(recording, dtype=np.float64)
    lo = min(m, len(src) // 4)
    probe = src[lo:lo + min(len(src) - 2 * lo, 10 * sample_rate)]
    c = correlate(rec[:lo + len(probe) + m], probe, mode="valid", method="fft")
    return (int(np.argmax(np.abs(c))) - lo) / sample_rate


def shift_words(words: list[Word], seconds: float) -> list[Word]:
    return [Word(w.text, w.start + seconds, w.end + seconds, w.speaker) for w in words]


def speaker_recall(ref: list[Word], hyp: list[Word]) -> dict[str, float]:
    """Per reference speaker: share of their words that are in the transcript (aligned as equal)."""
    found = {i for op, i, _ in align([w.text for w in ref], [w.text for w in hyp]) if op == "equal"}
    out = {}
    for spk in sorted({w.speaker for w in ref}):
        idx = [k for k, w in enumerate(ref) if w.speaker == spk]
        out[spk] = sum(k in found for k in idx) / len(idx)
    return out


# ── inserted non-speech (padded set) and dropped chunks ──────────────────────

def words_in_spans(words: list[Word], spans: list[tuple[float, float]], margin: float = 0.5) -> list[Word]:
    """The words whose middle lies inside a span, more than `margin` seconds
    from its edges (alignment puts the first or last word of speech a little
    into the silence next to it)."""
    out = []
    for w in words:
        mid = (w.start + w.end) / 2
        if any(a + margin < mid < b - margin for a, b in spans):
            out.append(w)
    return out


def invented_in_spans(ref: list[str], hyp: list[Word], spans: list[tuple[float, float]],
                     margin: float = 0.5) -> list[Word]:
    """The words of `hyp` inside a span (as words_in_spans) that the WER
    alignment matches to no reference word: text Whisper made up there, not
    real speech that alignment stretched or moved into the span."""
    matched = {j for op, _i, j in align(ref, [w.text for w in hyp]) if op == "equal"}
    inside = {id(w) for w in words_in_spans(hyp, spans, margin)}
    return [w for j, w in enumerate(hyp) if id(w) in inside and j not in matched]


def overlaps_any(start: float, end: float, items) -> bool:
    """Whether [start, end] overlaps any item's time (touching does not count)."""
    return any(i.start < end and start < i.end for i in items)


def no_speech_scores(chunks: list[dict], ref: list[Word], lag: float = 0.0) -> dict:
    """The no-speech check on one recording: chunks (from NoSpeech.last, times
    of the recording, `lag` seconds later than the reference), how many were
    dropped, how many of those held reference speech and how many of its
    words, the highest no-speech probability of a chunk with speech and the
    lowest of one without (where the threshold can go)."""
    speech_p, other_p = [], []
    dropped, dropped_speech, dropped_words, texts = 0, 0, 0, []
    for c in chunks:
        a, b = c["start"] - lag, c["end"] - lag
        inside = [w for w in ref if w.start < b and a < w.end]
        (speech_p if inside else other_p).append(c["no_speech_prob"])
        if c["dropped"]:
            dropped += 1
            texts.append(c["text"])
            if inside:
                dropped_speech += 1
                dropped_words += len(inside)
    return {
        "no_speech_chunks": len(chunks), "no_speech_dropped": dropped,
        "no_speech_dropped_speech": dropped_speech, "no_speech_dropped_words": dropped_words,
        "no_speech_max_speech": max(speech_p) if speech_p else float("nan"),
        "no_speech_min_other": min(other_p) if other_p else float("nan"),
        "no_speech_dropped_text": texts,
    }
