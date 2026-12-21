#!/usr/bin/env python3
"""Turn the Twi SDA Hymnal (Memeneda Akwanhwefo Nnwom) into a Hark hymnal source.

Source: lyrics.json from github.com/rejnac-foundation/twi-hymnal, a VideoPsalm
export of all 770 songs: hymns 1 to 695, then the Nkekaho supplement N1 to N55
and NG1 to NG20. The repo is MIT for its compilation. The Twi words belong to
their publisher.

    {"Songs": [{"ID", "Text" (title), "Verses": [{"ID"?, "Tag"? (1 = chorus), "Text"}]}]}

Output, two Hark JSON files that build-hymnal-packs.py packs together as
sda-twi:

    sda-twi.json          {"name": "SDA Hymnal (Twi)", "language": "tw",
                           "family": "sda", "songs": [...]}
    sda-twi-nkekaho.json  {"name": "Nkekaho (SDA Twi)", "language": "tw",
                           "songs": [...]}

Hymns 1 to 695 keep their numbers and join the English SDA Hymnal's family, so
the Twi or English switch finds them. The Nkekaho supplement has no English
version, so it is a hymnal of its own with no family, which keeps it in the
hymnal picker and in search. Its songs have no number and a title like
"N31 · Revive Thy Work O Lord", so the code stays what people say. Each hymn's
chorus is stored once, after verse 1, as a "Refrain" like the English SDA
Hymnal in hark.db.

The source was typed with stand-in characters. What this script repairs:

- Greek ε and έ are the Akan ɛ, and Greek Ͻ is a capital Ɔ.
- Twi has no c or v, so in the words a c is a misread e ("bac") and a v a
  misread y ("nhvira"). A capital C starting a word before a consonant
  ("Cbɔɔ", "n'Csɛe") is a misread Ɔ. The section mark "C." stays, and titles
  keep both letters because the Nkekaho titles are English.
- ´ and curly quotes are apostrophes; escaped \\" are plain quotes.
- ~ joins two words sung on one note. It becomes a space.
- č stands for either e or ɛ. Each word is settled by looking it up in the
  rest of the hymnal, first beside its neighbours ("Ne dɛ", "Wo nne"), then on
  its own. A word the hymnal can't settle gets e, or ɛ after hw ("hwɛ").
- A few Nkekaho songs swap ɛ and ɔ, or use one letter for both. Those songs
  are found by how many words read right each way, then every ɛ or ɔ in them
  is settled word by word the same way as č.
- A verse 1 typed twice keeps the later copy, and a chorus typed into a verse
  after "Nnyeso:" is split out.
- Verse numbers that skip (1, 3, 4 for three verses) are renumbered in order.
- Songs with no words are left out.

Lines follow download-twi-hymnal.ts, the old scraper for the same hymnal: a
verse is split after . ! ? ; : and a line over 150 characters is broken at the
comma nearest its middle. The build fails on anything Hark would show wrong: an
empty section, a line over 175 characters, a leaked verse number, HTML, a c or
v in the words, or any stand-in character left over.

ā ō ų ė and the grave and acute accents are singing marks on real letters, and
stay. Hyphens inside words (N-kyerɛ) are kept as typed.

Usage:

    python3 -I data/build-twi-sda-hymnal.py LYRICS_JSON OUT_DIR

It writes sda-twi.json and sda-twi-nkekaho.json into OUT_DIR, build-hymnal-packs.py's
SOURCES_DIR, and prints what it changed.
"""

import difflib
import html
import itertools
import json
import re
import sys
from collections import Counter
from pathlib import Path

NAME = "SDA Hymnal (Twi)"
NKEKAHO_NAME = "Nkekaho (SDA Twi)"
MAIN_MAX = 695
LINE_BREAK_TARGET = 150
GATE_MAX_LINE = 175

# Stand-in characters with one meaning everywhere.
CHAR_FIXES = {
    "Ͻ": "Ɔ",
    "έ": "ε",
    "´": "'",
    "‘": "'",
    "’": "'",
    "“": '"',
    "”": '"',
    "~": " ",
}

WORD = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)*")
CHORUS_MARK = re.compile(r"\**\s*\bnnyeso\b\s*\**\s*:?\s*\**", re.IGNORECASE)
CODE = re.compile(r"^(NG|N)\s*(\d+)\s+(.+)$", re.IGNORECASE)

# The two readings of each stand-in letter that needs a lookup.
CARON = {"č": ("e", "ɛ")}
OPEN = {
    "ε": ("ɛ", "ɔ"),
    "ɛ": ("ɛ", "ɔ"),
    "ɔ": ("ɛ", "ɔ"),
    "Ɛ": ("Ɛ", "Ɔ"),
    "Ɔ": ("Ɛ", "Ɔ"),
}
SWAP = str.maketrans({"ε": "ɔ", "ɛ": "ɔ", "ɔ": "ɛ", "Ɛ": "Ɔ", "Ɔ": "Ɛ"})

# Anything left of these means a stand-in character got through.
LEFTOVER = re.compile(r"[Ͱ-Ͽ֐-׿─-╿č~\\*<>´‘’“”]")
# A capital C read for Ɔ: it starts a word and a consonant follows. C before h,
# r or l is left, as English would have it.
MISREAD_O = re.compile(r"(?<![^\W\d_])C(?=[bdfgkmnpstwy])")
HTML_ENTITY = re.compile(r"&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);")
LEAKED_VERSE_NUMBER = re.compile(r"^\s*\d+\.")


def normalize_akan(s):
    """The same repairs as normalizeAkan in download-twi-hymnal.ts."""
    return s.replace("ε", "ɛ").replace("כ", "ɔ").replace("╏", "")


def fix_chars(s, tally):
    """Repairs that need no lookup."""
    # A lone \ is an escaped quote that lost its quote (#600 "mo\.").
    for bad, good in (('\\"', '"'), ("\\", '"'), ("**", "")):
        if bad in s:
            tally[f"{bad} to {good!r}"] += s.count(bad)
            s = s.replace(bad, good)
    # The only word typed with a letter missing (#401 "B'č a", everywhere else "B'rč a").
    s, n = re.subn(r"\bB'č(?= a\b)", "B'rč", s)
    tally["B'č to B'rč"] += n
    s, n = re.subn(r"(?i)<?\bbr\s*/?>", " ", s)
    tally["<br> made a space"] += n
    s = html.unescape(s)
    for bad, good in CHAR_FIXES.items():
        if bad in s:
            tally[f"{bad} to {good!r}"] += s.count(bad)
            s = s.replace(bad, good)
    return re.sub(r"\s+", " ", s).strip()


def fix_letters(text, tally):
    """Letters Twi doesn't have, read for ones it does. Words only, not titles."""
    for bad, good in (("c", "e"), ("v", "y")):
        if bad in text:
            tally[f"{bad} to {good!r}"] += text.count(bad)
            text = text.replace(bad, good)
    text, n = MISREAD_O.subn("Ɔ", text)
    tally["C to 'Ɔ'"] += n
    return text


def key(word):
    """Elision doesn't change a word's vowels, so B're counts for Bre."""
    return word.lower().replace("'", "")


class Lexicon:
    """Word and word-pair counts from the hymnal's own clean text."""

    def __init__(self):
        self.words = Counter()
        self.pairs = Counter()
        self.before = {}
        self.after = {}

    def add(self, text):
        words = [key(w) for w in WORD.findall(text)]
        for i, w in enumerate(words):
            if any(c in w for c in CARON):
                continue
            self.words[w] += 1
            if i + 1 < len(words) and not any(c in words[i + 1] for c in CARON):
                self.pairs[(w, words[i + 1])] += 1
                self.before.setdefault(words[i + 1], Counter())[w] += 1
                self.after.setdefault(w, Counter())[words[i + 1]] += 1

    def stem_pairs(self, stem, word, side):
        """Pairs for any word ending in `stem`, so mɛhwe ase counts hwe ase."""
        seen = self.before if side == "next" else self.after
        return sum(n for w, n in seen.get(word, {}).items() if w.endswith(stem))

    def known(self, text):
        """How many words with an open vowel the lexicon has seen twice or more."""
        words = [key(w) for w in WORD.findall(text) if any(c in w for c in "ɛɔ")]
        return sum(1 for w in words if self.words[w] >= 2), len(words)


def readings(word, letters):
    spots = [i for i, c in enumerate(word) if c in letters]
    if len(spots) > 10:
        return []
    out = []
    for combo in itertools.product(*(letters[word[i]] for i in spots)):
        chars = list(word)
        for i, c in zip(spots, combo):
            chars[i] = c
        out.append("".join(chars))
    return out


def settle(word, prev, nxt, lexicon, letters, fallback):
    """Pick a reading of `word`. Returns (reading, how it was settled)."""
    options = readings(word, letters)
    if not options:
        return fallback(word), "fallback"
    low = [key(o) for o in options]
    prev, nxt = key(prev), key(nxt)
    beside = [lexicon.pairs[(prev, o)] + lexicon.pairs[(o, nxt)] for o in low]
    best = max(beside)
    if best > 0 and beside.count(best) == 1:
        return options[beside.index(best)], "beside its neighbours"
    # Verbs take prefixes (me-, wɔa-, mma-), so look at the stem too: the
    # letters from just before the first stand-in to the end. Short stems match
    # many words, so only a clear lead counts. The next word goes first, since
    # "a" or "na" before a verb says nothing about it.
    cut = max(0, key(word).find(next(c for c in key(word) if c in letters)) - 2)
    if cut:
        stems = [o[cut:] for o in low]
        for side, other in (("next", nxt), ("prev", prev)):
            beside = sorted(((lexicon.stem_pairs(st, other, side), i) for i, st in enumerate(stems)), reverse=True)
            (best, i), runner_up = beside[0], beside[1][0]
            if best >= 3 and best >= 3 * runner_up:
                return options[i], "by its stem beside its neighbours"
    alone = [lexicon.words[o] for o in low]
    if sum(1 for n in alone if n) == 1:
        return options[next(i for i, n in enumerate(alone) if n)], "the only reading in use"
    best = max(alone)
    if best > 0 and alone.count(best) == 1:
        return options[alone.index(best)], "on its own"
    return fallback(word), "fallback"


def caron_fallback(word):
    return re.sub(r"(?<=hw)č", "ɛ", word).replace("č", "e")


def settle_text(text, lexicon, letters, fallback, log):
    """Settle every word in `text` that holds one of `letters`."""
    spans = list(WORD.finditer(text))
    words = [m.group(0) for m in spans]
    out, last = [], 0
    prev = ""
    for i, m in enumerate(spans):
        word = words[i]
        if any(c in word for c in letters):
            nxt = words[i + 1].lower() if i + 1 < len(words) else ""
            nxt = fallback(nxt)
            done, how = settle(word, prev, nxt, lexicon, letters, fallback)
            log.append((word, done, how))
        else:
            done = word
        out.append(text[last : m.start()])
        out.append(done)
        last = m.end()
        prev = done.lower()
    out.append(text[last:])
    return "".join(out)


def break_long(line, limit=LINE_BREAK_TARGET):
    """breakLong from download-twi-hymnal.ts."""
    if len(line) <= limit:
        return [line]
    stage, rest = [], line
    while len(rest) > limit:
        stops = [i for i, c in enumerate(rest) if c in ",;"]
        if not stops:
            break
        mid = len(rest) / 2
        cut = min(stops, key=lambda s: abs(s - mid))
        stage.append(rest[: cut + 1].strip())
        rest = rest[cut + 1 :].strip()
    stage.append(rest)
    out = []
    for piece in stage:
        while len(piece) > limit:
            cut = piece.rfind(" ", 0, limit + 1)
            if cut <= 0:
                break
            out.append(piece[:cut].strip())
            piece = piece[cut + 1 :].strip()
        if piece:
            out.append(piece)
    return [p for p in out if p]


def to_lines(text):
    """stanzaToLines from download-twi-hymnal.ts."""
    lines = []
    for seg in re.split(r"(?<=[.!?;:])\s+", text):
        lines.extend(s.strip() for s in break_long(seg.strip()) if s.strip())
    return lines


def same_words(a, b):
    letters = lambda s: re.sub(r"[^\w]", "", s.lower())
    return difflib.SequenceMatcher(None, letters(a), letters(b)).ratio()


def stanzas_of(song, tally):
    """The song's verses and its one chorus, as clean source text."""
    verses, choruses = [], []
    for v in song["Verses"]:
        text = fix_chars(v.get("Text") or "", tally)
        if not text:
            continue
        if v.get("Tag") == 1:
            choruses.append(text)
            continue
        parts = CHORUS_MARK.split(text, maxsplit=1)
        if len(parts) == 2:
            tally["chorus split out of a verse"] += 1
            text = parts[0].strip()
            if parts[1].strip():
                choruses.append(parts[1].strip())
        verses.append({"text": text, "first": "ID" not in v})
    firsts = [i for i, v in enumerate(verses) if v["first"]]
    if len(firsts) > 1:
        kept = verses[firsts[-1]]
        for i in firsts[:-1]:
            ratio = same_words(verses[i]["text"], kept["text"])
            if ratio < 0.7:
                raise SystemExit(f"#{song['ID']}: two different first verses ({ratio:.2f} alike)")
            tally["verse 1 typed twice, earlier copy dropped"] += 1
        verses = [v for i, v in enumerate(verses) if i not in firsts[:-1]]
    distinct = list(dict.fromkeys(choruses))
    if len(distinct) > 1:
        raise SystemExit(f"#{song['ID']}: {len(distinct)} different choruses")
    tally["chorus copies dropped"] += max(0, len(choruses) - 1)
    ids = [v.get("ID") or 1 for v in song["Verses"] if v.get("Tag") != 1]
    if ids and ids != list(range(1, len(ids) + 1)) and len(firsts) <= 1:
        tally["songs with verse numbers renumbered"] += 1
    return [v["text"] for v in verses], (distinct[0] if distinct else None)


def code_of(song):
    """("N", 31, name) for a supplement song, checked against its place in the file."""
    m = CODE.match(song["Text"].strip())
    if not m:
        raise SystemExit(f"#{song['ID']}: no N or NG code in {song['Text']!r}")
    prefix, n, name = m.group(1).upper(), int(m.group(2)), m.group(3)
    want = ("N", song["ID"] - MAIN_MAX) if song["ID"] <= MAIN_MAX + 55 else ("NG", song["ID"] - MAIN_MAX - 55)
    if (prefix, n) != want:
        raise SystemExit(f"#{song['ID']}: code {prefix}{n}, expected {want[0]}{want[1]}")
    return prefix, n, name


def clean_title(s):
    """An apostrophe at either end is elision ('Gyenkwa, Hen'), so only a
    wrapping pair of double quotes goes."""
    s = re.sub(r"\s+", " ", normalize_akan(s)).strip()
    if len(s) > 2 and s[0] == s[-1] == '"':
        s = s[1:-1].strip()
    return s[:1].upper() + s[1:]


def gate(songs):
    """Fail on anything Hark would show wrong. Returns the longest line."""
    longest, bad = 0, []
    numbers = Counter(s["number"] for s in songs if s["number"] is not None)
    bad += [f"#{n} used twice" for n, c in numbers.items() if c > 1]
    for s in songs:
        where = f"#{s['number']}" if s["number"] is not None else s["title"]
        if s["number"] is None and not re.match(r"^NG?\d+ · \S", s["title"]):
            bad.append(f"{where}: coded title isn't 'CODE · name'")
        if LEFTOVER.search(s["title"]):
            bad.append(f"{where}: stand-in character in title")
        if not s["sections"]:
            bad.append(f"{where}: no sections")
        for sec in s["sections"]:
            lines = sec["text"].split("\n")
            if not any(l.strip() for l in lines):
                bad.append(f"{where} {sec['label']}: empty")
            for l in lines:
                longest = max(longest, len(l))
                if len(l) > GATE_MAX_LINE:
                    bad.append(f"{where}: line of {len(l)} characters")
                if LEAKED_VERSE_NUMBER.match(l):
                    bad.append(f"{where}: leaked verse number: {l}")
                if HTML_ENTITY.search(l):
                    bad.append(f"{where}: HTML: {l}")
                if LEFTOVER.search(l):
                    bad.append(f"{where}: stand-in character: {l}")
                if re.search(r"[cv]", l):
                    bad.append(f"{where}: c or v in the words: {l}")
    if bad:
        print("\n".join(bad[:60]), file=sys.stderr)
        raise SystemExit(f"quality gate failed: {len(bad)} problems")
    return longest


def build(source):
    tally, dropped = Counter(), []
    raw = [s for s in source["Songs"]]
    if [s["ID"] for s in raw] != list(range(1, len(raw) + 1)):
        raise SystemExit("song IDs aren't 1 to N in order")

    cleaned = []
    for song in raw:
        verses, chorus = stanzas_of(song, tally)
        if not verses and not chorus:
            dropped.append(song["ID"] if song["ID"] <= MAIN_MAX else "".join(map(str, code_of(song)[:2])))
            continue
        title = fix_chars(song["Text"], tally)
        cleaned.append({"id": song["ID"], "title": title, "verses": verses, "chorus": chorus})

    def all_text(c):
        return " ".join([c["title"], *c["verses"], c["chorus"] or ""])

    # Words from the main hymns decide which supplement songs have their open
    # vowels mixed up.
    base = Lexicon()
    for c in cleaned:
        if c["id"] <= MAIN_MAX:
            base.add(normalize_akan(all_text(c)))
    # A song reads better swapped, or writes ɔ for both and reads badly as is.
    # The value is what a word the lookup can't settle falls back to.
    mixed = {}
    for c in cleaned:
        text = normalize_akan(all_text(c))
        if c["id"] <= MAIN_MAX or not any(ch in text for ch in "ɛɔƐƆ"):
            continue
        as_is, n = base.known(text)
        swapped, _ = base.known(text.translate(SWAP))
        if swapped >= as_is + 3:
            mixed[c["id"]] = lambda w: w.translate(SWAP)
        elif not re.search("[ɛƐ]", text) and n >= 10 and as_is < 0.75 * n:
            mixed[c["id"]] = normalize_akan

    lexicon = Lexicon()
    for c in cleaned:
        if c["id"] not in mixed:
            lexicon.add(normalize_akan(all_text(c)))

    caron_log, open_log = [], []

    def repair(text, song_id):
        if song_id in mixed:
            text = settle_text(text, lexicon, OPEN, mixed[song_id], open_log)
        text = settle_text(text, lexicon, CARON, caron_fallback, caron_log)
        return normalize_akan(text)

    def words(text, song_id):
        return fix_letters(repair(text, song_id), tally)

    songs = []
    for c in cleaned:
        sections = []
        for i, v in enumerate(c["verses"], 1):
            sections.append({"kind": "verse", "label": f"Verse {i}", "text": words(v, c["id"])})
            if i == 1 and c["chorus"]:
                sections.append({"kind": "refrain", "label": "Refrain", "text": words(c["chorus"], c["id"])})
        if not c["verses"]:
            sections.append({"kind": "refrain", "label": "Refrain", "text": words(c["chorus"], c["id"])})
        for sec in sections:
            lines = to_lines(sec["text"])
            tally["extra lines from breaking at 150"] += sum(1 for l in lines if len(l) > 0) - len(re.split(r"(?<=[.!?;:])\s+", sec["text"]))
            sec["text"] = "\n".join(lines)
        if c["id"] <= MAIN_MAX:
            number, title = c["id"], clean_title(repair(c["title"], c["id"]))
        else:
            prefix, n, name = code_of({"ID": c["id"], "Text": c["title"]})
            number, title = None, f"{prefix}{n} · {clean_title(repair(name, c['id']))}"
        songs.append({"number": number, "title": title, "sections": sections})

    longest = gate(songs)
    hymnal = {
        "name": NAME,
        "language": "tw",
        "family": "sda",
        "songs": [s for s in songs if s["number"] is not None],
    }
    nkekaho = {
        "name": NKEKAHO_NAME,
        "language": "tw",
        "songs": [s for s in songs if s["number"] is None],
    }
    report = {
        "songs in": len(raw),
        "songs out": len(songs),
        "numbered": sum(1 for s in songs if s["number"] is not None),
        "coded": sum(1 for s in songs if s["number"] is None),
        "dropped, no words": dropped,
        "with a refrain": sum(1 for s in songs if any(x["kind"] == "refrain" for x in s["sections"])),
        "longest line": longest,
        "fixes": dict(tally),
        "songs with ɛ and ɔ mixed up": sorted(mixed),
        "č settled": dict(Counter(how for _, _, how in caron_log)),
        "č by fallback": sorted({f"{w} -> {d}" for w, d, how in caron_log if how == "fallback"}),
        "ɛ/ɔ settled in mixed songs": dict(Counter(how for _, _, how in open_log)),
        "ɛ/ɔ words changed in mixed songs": sum(1 for w, d, _ in open_log if normalize_akan(w) != d),
    }
    return (hymnal, nkekaho), report, caron_log, open_log


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    source = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    hymnals, report, _, _ = build(source)
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    for name, hymnal in zip(("sda-twi.json", "sda-twi-nkekaho.json"), hymnals):
        (out / name).write_text(
            json.dumps(hymnal, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
        )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
