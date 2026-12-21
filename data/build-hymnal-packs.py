#!/usr/bin/env python3
"""Build the hymnal packs that Hark downloads, and add them to the catalogue.

Each pack is a zip holding one pack.json:

    {"format": 1, "hymnals": [{"slug": "pcg", <Hark hymnal JSON>}, ...]}

A pack can hold one book in more than one language. The hymnals share a
family, the first one is the one the Hymns tab shows, and the Twi or English
switch finds the others. A supplement with no other language can come along as
a hymnal with no family, so it shows on its own. Every slug is the pack's id or
starts with "id-", so Hark can tell a pack is already on the computer.

Sources are Hark hymnal JSON files, the same format Manage hymnals imports:

    {"name", "language", "family", "songs": [{"number", "title",
     "sections": [{"kind", "label", "text"}]}]}

Usage:

    python3 -I data/build-hymnal-packs.py SOURCES_DIR OUT_DIR RELEASE_URL CATALOGUE

RELEASE_URL is where the packs will be uploaded, such as
https://github.com/<owner>/hark-packs/releases/download/hymnals-1. CATALOGUE is
the hark-packs catalogue.json. Its "hymnals" list is replaced and its Bibles
are kept. The packs land in OUT_DIR.
"""

import hashlib
import json
import sys
import zipfile
from pathlib import Path

# Each pack: id, name, licence, and its hymnals as (source file, slug), first
# one first.
PACKS = [
    (
        "pcg",
        "Presbyterian Hymnal",
        "© Presbyterian Church of Ghana",
        [("pcg-en.json", "pcg"), ("pcg-twi.json", "pcg-twi")],
    ),
    (
        "nch",
        "New Catholic Hymnal",
        "© the authors and publishers",
        [("nch.json", "nch")],
    ),
    (
        "catholic-hymnal",
        "Catholic Hymnal",
        "© the authors and publishers",
        [("ch.json", "catholic-hymnal")],
    ),
    # Made by build-twi-sda-hymnal.py. The hymns join the built-in English SDA
    # Hymnal's family, so the Twi or English switch finds them. The Nkekaho
    # supplement has no English version and shows as its own hymnal.
    (
        "sda-twi",
        "SDA Hymnal (Twi)",
        "© the authors and publishers",
        [("sda-twi.json", "sda-twi"), ("sda-twi-nkekaho.json", "sda-twi-nkekaho")],
    ),
]

# The section kinds Hark knows (KNOWN_KINDS in hymnal_import.rs).
KINDS = {"verse", "refrain", "chorus", "bridge", "other"}


def check(hymnal, source):
    """Fail the build on anything Hark would skip, so a pack never loses a hymn."""
    if not hymnal.get("name", "").strip():
        raise SystemExit(f"{source}: no name")
    songs = hymnal.get("songs") or []
    if not songs:
        raise SystemExit(f"{source}: no songs")
    numbers = set()
    for song in songs:
        where = f"{source} #{song.get('number')}"
        if not str(song.get("title", "")).strip():
            raise SystemExit(f"{where}: no title")
        number = song.get("number")
        if number is not None:
            if not isinstance(number, int) or number < 1:
                raise SystemExit(f"{where}: number must be a whole number")
            if number in numbers:
                raise SystemExit(f"{where}: number used twice")
            numbers.add(number)
        sections = [s for s in song.get("sections") or [] if str(s.get("text", "")).strip()]
        if not sections:
            raise SystemExit(f"{where}: no words")
        for s in sections:
            if s.get("kind", "verse") not in KINDS:
                raise SystemExit(f"{where}: unknown section kind {s.get('kind')!r}")
        song["sections"] = sections
    return len(songs)


def write_zip(pack, path):
    body = json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    info = zipfile.ZipInfo("pack.json", date_time=(2026, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(info, body, compresslevel=9)
    return len(body)


def main():
    if len(sys.argv) != 5:
        raise SystemExit(__doc__)
    sources, out = Path(sys.argv[1]), Path(sys.argv[2])
    release, catalogue_path = sys.argv[3].rstrip("/"), Path(sys.argv[4])
    out.mkdir(parents=True, exist_ok=True)
    catalogue = json.loads(catalogue_path.read_text(encoding="utf-8"))
    if catalogue.get("format") != 1:
        raise SystemExit("catalogue.json isn't format 1")

    entries = []
    for pack_id, name, licence, members in PACKS:
        hymnals, languages, counts = [], [], []
        for file, slug in members:
            if slug != pack_id and not slug.startswith(f"{pack_id}-"):
                raise SystemExit(f"{slug}: must be {pack_id} or start with {pack_id}-")
            hymnal = json.loads((sources / file).read_text(encoding="utf-8"))
            counts.append(check(hymnal, file))
            hymnals.append({"slug": slug, **hymnal})
            languages.append(hymnal.get("language") or "en")
        families = {h["family"] for h in hymnals if h.get("family")}
        if len(members) > 1 and len(families) != 1:
            raise SystemExit(f"{pack_id}: the languages of one book share one family")
        zip_name = f"{pack_id}.zip"
        unpacked = write_zip({"format": 1, "hymnals": hymnals}, out / zip_name)
        blob = (out / zip_name).read_bytes()
        entries.append({
            "id": pack_id,
            "name": name,
            "languages": languages,
            "license": licence,
            "songs": counts[0],
            "url": f"{release}/{zip_name}",
            "bytes": len(blob),
            "unpacked_bytes": unpacked,
            "sha256": hashlib.sha256(blob).hexdigest(),
        })
        print(f"{pack_id}: {' + '.join(map(str, counts))} hymns, {len(blob) / 1e6:.2f} MB")

    catalogue["hymnals"] = entries
    catalogue_path.write_text(
        json.dumps(catalogue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
