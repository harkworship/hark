#!/usr/bin/env python3
"""Build the Bible packs that Hark downloads, and the catalogue that lists them.

Each pack is a zip holding one pack.json. Hark reads it with serde, so a pack
can't carry SQL or anything else that runs. The catalogue gives every pack's
download address, size and sha256, and Hark checks both before it installs.

Sources are scrollmapper/bible_databases JSON (MIT), the same files
build-bible-db.ts reads for the bundled Bibles:

    curl -LO https://raw.githubusercontent.com/scrollmapper/bible_databases/master/formats/json/BSB.json

Usage:

    python3 -I data/build-bible-packs.py SOURCES_DIR OUT_DIR RELEASE_URL

RELEASE_URL is where the packs will be uploaded, such as
https://github.com/<owner>/hark-packs/releases/download/bibles-1. The packs and
catalogue.json land in OUT_DIR.

Only free Bibles go in. Each needs a licence that lets anyone share it.
"""

import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

# Book abbreviations, the same ones build-bible-db.ts gives the bundled Bibles.
BOOK_ABBREVS = {
    "Genesis": "Gen", "Exodus": "Exod", "Leviticus": "Lev", "Numbers": "Num",
    "Deuteronomy": "Deut", "Joshua": "Josh", "Judges": "Judg", "Ruth": "Ruth",
    "1 Samuel": "1Sam", "2 Samuel": "2Sam", "1 Kings": "1Kgs", "2 Kings": "2Kgs",
    "1 Chronicles": "1Chr", "2 Chronicles": "2Chr", "Ezra": "Ezra", "Nehemiah": "Neh",
    "Esther": "Esth", "Job": "Job", "Psalms": "Ps", "Proverbs": "Prov",
    "Ecclesiastes": "Eccl", "Song of Solomon": "Song", "Isaiah": "Isa", "Jeremiah": "Jer",
    "Lamentations": "Lam", "Ezekiel": "Ezek", "Daniel": "Dan", "Hosea": "Hos",
    "Joel": "Joel", "Amos": "Amos", "Obadiah": "Obad", "Jonah": "Jonah", "Micah": "Mic",
    "Nahum": "Nah", "Habakkuk": "Hab", "Zephaniah": "Zeph", "Haggai": "Hag",
    "Zechariah": "Zech", "Malachi": "Mal", "Matthew": "Matt", "Mark": "Mark",
    "Luke": "Luke", "John": "John", "Acts": "Acts", "Romans": "Rom",
    "1 Corinthians": "1Cor", "2 Corinthians": "2Cor", "Galatians": "Gal",
    "Ephesians": "Eph", "Philippians": "Phil", "Colossians": "Col",
    "1 Thessalonians": "1Thess", "2 Thessalonians": "2Thess", "1 Timothy": "1Tim",
    "2 Timothy": "2Tim", "Titus": "Titus", "Philemon": "Phlm", "Hebrews": "Heb",
    "James": "Jas", "1 Peter": "1Pet", "2 Peter": "2Pet", "1 John": "1John",
    "2 John": "2John", "3 John": "3John", "Jude": "Jude", "Revelation": "Rev",
}

CJK = r"[　-〿㐀-鿿＀-￯「」『』]"


def tidy_chinese(text):
    # The source puts a space between most words. Chinese is written without them.
    return re.sub(rf"(?<={CJK})\s+(?={CJK})", "", text)


def tidy_elberfelder(text):
    # "(H5:20)" gives the Hebrew verse number where it differs. Readers in the room don't need it.
    return re.sub(r"^\(H\d+:\d+\)\s*", "", text)


def tidy_livre(text):
    # Footnotes are inline, as "/fn/key…/*key note/*fn".
    return re.sub(r"\s*/fn/.*?/\*fn", "", text)


# Each pack: source file, abbreviation, title, language, licence, and a text fix.
PACKS = [
    ("BSB.json", "BSB", "Berean Standard Bible", "en", "Public domain", None),
    ("ASV.json", "ASV", "American Standard Version (1901)", "en", "Public domain", None),
    ("YLT.json", "YLT", "Young's Literal Translation (1898)", "en", "Public domain", None),
    ("GerElb1905.json", "GerElb1905", "Elberfelder (1905)", "de", "Public domain", tidy_elberfelder),
    ("ChiUn.json", "ChiUn", "和合本 Chinese Union (Traditional)", "zh", "Public domain", tidy_chinese),
    ("SpaRV.json", "SpaRV", "Reina-Valera 1909", "es", "Public domain", None),
    ("FreJND.json", "FreJND", "J.N. Darby French 1885", "fr", "Public domain", None),
    ("PorBLivre.json", "PorBLivre", "Bíblia Livre", "pt", "Creative Commons BY 3.0", tidy_livre),
]


def build_pack(source, abbreviation, title, language, licence, tidy):
    data = json.loads(source.read_text(encoding="utf-8"))
    books = []
    verses = 0
    for index, book in enumerate(data["books"]):
        number = index + 1
        chapters = []
        for chapter in book["chapters"]:
            kept = []
            for verse in chapter["verses"]:
                text = verse["text"].strip()
                if tidy:
                    text = tidy(text).strip()
                if text:
                    kept.append({"verse": int(verse["verse"]), "text": text})
            if kept:
                chapters.append({"chapter": int(chapter["chapter"]), "verses": kept})
                verses += len(kept)
        books.append({
            "number": number,
            "name": book["name"],
            "abbreviation": BOOK_ABBREVS.get(book["name"], book["name"][:4]),
            "testament": "OT" if number <= 39 else "NT",
            "chapters": chapters,
        })
    if len(books) != 66:
        raise SystemExit(f"{abbreviation}: expected 66 books, found {len(books)}")
    pack = {
        "format": 1,
        "abbreviation": abbreviation,
        "title": title,
        "language": language,
        "license": licence,
        "books": books,
    }
    return pack, verses


def write_zip(pack, path):
    body = json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    info = zipfile.ZipInfo("pack.json", date_time=(2026, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(info, body, compresslevel=9)
    return len(body)


def main():
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    sources, out, release = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3].rstrip("/")
    out.mkdir(parents=True, exist_ok=True)
    entries = []
    for file, abbreviation, title, language, licence, tidy in PACKS:
        pack, verses = build_pack(sources / file, abbreviation, title, language, licence, tidy)
        name = f"{abbreviation}.zip"
        unpacked = write_zip(pack, out / name)
        blob = (out / name).read_bytes()
        entries.append({
            "abbreviation": abbreviation,
            "title": title,
            "language": language,
            "license": licence,
            "url": f"{release}/{name}",
            "bytes": len(blob),
            "unpacked_bytes": unpacked,
            "sha256": hashlib.sha256(blob).hexdigest(),
            "verses": verses,
        })
        print(f"{abbreviation}: {verses} verses, {len(blob) / 1e6:.1f} MB")
    catalogue = {"format": 1, "bibles": entries}
    (out / "catalogue.json").write_text(
        json.dumps(catalogue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
