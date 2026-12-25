# Hymnal Import Formats

Hark ships with two built-in song collections (see [Bundled Collections](#bundled-collections)) and lets you add your own hymnals via the **Manage Hymnals** dialog (Library → Songs tab → folder-import icon next to the hymnal picker). Three on-disk formats are accepted.

## Overview

User-imported hymnals are stored in SQLite alongside the built-in data:

```
<app-local-data>/hymnals/user-hymnals.db
```

Built-in hymnals ship inside Hark's own `hark.db`, which is read-only — they cannot be renamed or deleted. User-imported hymnals can be renamed or deleted at any time from the Manage Hymnals dialog, and any hymnal can be switched off there.

---

## Format 1: Hark JSON

A single `.json` file describing one hymnal with its complete song list. This is the most expressive import format and is suitable for programmatic generation or migration from other systems.

### Schema

```json
{
  "name": "My Hymnal",
  "language": "en",
  "family": "Baptist",
  "songs": [
    {
      "number": 1,
      "title": "All Creatures of Our God and King",
      "sections": [
        { "kind": "verse", "label": "Verse 1", "text": "All creatures of our God and King\nLift up your voice and with us sing" },
        { "kind": "chorus", "text": "Praise Him, praise Him\nAlleluia" },
        { "kind": "verse", "label": "Verse 2", "text": "Thou rushing wind that art so strong\nYe clouds that sail in heaven along" }
      ]
    }
  ]
}
```

### Fields

**Top-level**

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `name` | string | Yes | — | Display name for the hymnal |
| `language` | string | No | `"en"` | BCP-47 language tag (e.g. `"en"`, `"es"`, `"fr"`) |
| `family` | string | No | `null` | Optional denomination or grouping label |
| `songs` | array | No | `[]` | The song list; an empty array produces an error |

**Song object**

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `number` | integer | No | `null` | Hymn number; used in search and display |
| `title` | string | Yes | — | Song title; a missing or blank title causes the song to be skipped |
| `sections` | array | Yes | — | At least one non-empty section is required |

**Section object**

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `kind` | string | No | `"verse"` | One of `verse`, `refrain`, `chorus`, `bridge`, `other`; any other value is normalized to `"other"` |
| `label` | string | No | derived | Display label, e.g. `"Verse 1"`, `"Refrain"`. If omitted, derived from kind and position (see below) |
| `text` | string | Yes | — | Lyric lines joined by `\n`; an empty or whitespace-only section is dropped |

### Label derivation

When `label` is omitted the backend derives one from the section's `kind` and its ordinal position within sections of that kind:

| Kind | 1st | 2nd+ |
|------|-----|------|
| `verse` | `"Verse 1"` | `"Verse 2"`, `"Verse 3"`, … |
| `chorus` | `"Chorus"` | `"Chorus 2"`, … |
| `refrain` | `"Refrain"` | `"Refrain 2"`, … |
| `bridge` | `"Bridge"` | `"Bridge 2"`, … |
| `other` | `"Section"` | `"Section 2"`, … |

### Import behavior

- **Name**: taken from `name` in the JSON; the name prompt in the dialog is skipped.
- **Empty-text sections**: silently dropped before the song is stored.
- **Songs without sections** (or without a title after dropping empties): skipped and reported in the import result.
- **`language` blank or missing**: defaults to `"en"`.

---

## Format 2: TXT Folder

A folder of plain-text files — one `.txt` per hymn — using the SDA raw-text convention. This is the format used by the [ariseforgod/adventist_hymnal](https://github.com/ariseforgod/adventist_hymnal) community dataset.

### File naming

```
001.txt   → Hymn #1
042.txt   → Hymn #42
song.txt  → No number (bare title parsed from first line)
```

The leading numeric run in the filename is used as a fallback hymn number if the first line does not contain one.

### File structure

```text
001 – Praise to the Lord

1
Praise to the Lord, the Almighty, the King of creation!
O my soul, praise Him, for He is thy health and salvation!

Chorus
Praise to the Lord! Praise to the Lord!

2
Praise to the Lord, who doth prosper thy work and defend thee;
Surely His goodness and mercy here daily attend thee.
```

**Rules:**

- **First non-empty line**: the title line. Format is `NNN – Title` (en-dash, em-dash, or plain hyphen) or a bare title when there is no leading number.
- **Blank lines**: used only to separate elements; they do not become section breaks by themselves.
- **Bare number (`1`, `2`, …)**: starts a verse with label `"Verse N"`.
- **Word markers**: a line that is one of the following words (optionally followed by a number and optionally ending with `:`) opens a named section:
  - `Refrain`, `Chorus`, `Bridge`, `Coda`, `Ending`, `Interlude`, `Vamp`, `Tag`, `Antiphon`
  - Examples: `Chorus`, `Chorus 2`, `Refrain:`
- **Body lines**: all other non-blank lines are lyrics appended to the current section.
- **Implicit Verse 1**: if the first body lines have no preceding verse-number marker, an implicit `"Verse 1"` section is opened.

### Import behavior

- **`name` is required** for a TXT folder (provide it in the name prompt; the folder itself carries no metadata).
- **Language**: always `"en"` — TXT folders carry no language metadata.
- Per-file read errors and files that yield no title or no sections are skipped and reported.

---

## Format 3: OpenLyrics (.zip)

A `.zip` archive of `*.xml` files in [OpenLyrics](https://openlyrics.org/) format (version 0.8). This is the interchange format used by OpenLP and many other worship software packages.

### What is supported

| Feature | Support |
|---------|---------|
| `<title>` | First title used as the song title |
| `<songbook entry="N">` | The first songbook's entry used as the hymn number, when it is a number |
| Verse kinds `v`, `c`, `b`, `p`, `e` | Mapped to `verse`, `chorus`, `bridge`, `other` (Pre-Chorus), `other` (Ending) |
| `<br/>` inside `<lines>` | Converted to `\n` |
| Multiple `<lines>` in a `<verse>` | Joined as separate stanzas (blank-line separated) |
| Chords (`<chord/>`) | Stripped; surrounding text preserved |
| Comments (`<comment>`) | Stripped entirely |
| Namespace prefixes | Tolerated (matched on local names) |
| Language-variant labels (`lang="he"`) | Suffix appended **only** when the same verse `name` appears more than once (e.g. `v1` in both `lang="en"` and `lang="he"`); a lone `v1 lang="he"` stays `"Verse 1"`. A verse with a `translit` attribute becomes `"Verse 1 (he, translit)"`. |
| `.zip` of `.xml` files | Yes |
| Folder of `.xml` files | Supported by the backend; not exposed in the dialog (import a .zip instead). Note: the "Text folder" button in the dialog invokes the Hark TXT parser, not the OpenLyrics parser. |
| Single `.xml` file | Not exposed in the dialog; use zip |

### Known limitations

- **`verseOrder` is ignored.** Sections are imported in document order. If a song's `verseOrder` repeats a chorus after every verse (e.g. `v1 c v2 c v3 c`), the chorus will appear only once in Hark, at its document position. This is a known limitation of the current import.
- Only the **first title** is used; alternate titles are discarded.
- Only the **first `<songbook>`** is read. If its entry isn't a number, the song has no hymn number, even when a later songbook has one.

### Import behavior

- **`name` prompt**: the dialog pre-fills it from the zip filename stem (title-cased); you can edit before importing.
- Per-file parse failures are skipped and counted. The island says how many there were and quotes the first.

---

## Managing Hymnals

Open the Manage Hymnals dialog from the Library's Songs tab (Ctrl+L, or Cmd+L on a Mac) by clicking the folder-import icon next to the hymnal picker.

- **On and off**: every hymnal has a switch, built-in ones too. One that's off is left out of song lists, searches and what Hark hears, and its row says "Off". Songs from it that are already in the schedule, Preview or on screen keep working. The row that a number said on its own ("hymn 250") goes to says "Hymn numbers go here".
- **Add a hymnal**: the packs Hark offers are listed under the installed ones, each added with one press. A pack's hymnals can be renamed and deleted like imported ones.
- **Rename**: click the pencil icon on any hymnal that isn't built in, type a new name, press Enter, click the checkmark or click anywhere else to save it. Esc keeps the old name.
- **Correct**: import the fixed file under the same name. Hark says you already have that hymnal and offers **Replace**, **Keep both** and **Cancel**. Replacing gives its songs in the schedule and Preview the new words. What's on screen stays as it is until you show it again. A song that isn't in the new file keeps its old words in the schedule. If the new file can't be saved, the old hymnal stays whole. Only a hymnal you imported can be replaced, never one that came with Hark or was downloaded.
- **Delete**: click the bin icon. Hark asks "Remove <name> from the library?", with **Keep it** and **Remove**.
- **Deleting a hymnal does not break schedule items.** Schedule items snapshot their section text when they are added to the schedule, and again when their hymnal is replaced; deleting the source hymnal leaves existing schedule entries intact.

---

## Bundled Collections

Hark ships with two read-only hymnals:

| Hymnal | Slug | Source | License / posture |
|--------|------|--------|---------|
| **SDA Hymnal** | `sda` | [ariseforgod/adventist_hymnal](https://github.com/ariseforgod/adventist_hymnal) community dataset | © Review and Herald Publishing Association. Many of its words and tunes are still in copyright. Hark redistributes it with permission |
| **Popular Hymns** | `popular` | [Open Hymnal Project](http://openhymnal.org/), with line breaks from Project Gutenberg hymnals | Public domain |

[THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) has the full notice for each. Both ship inside `hark.db`, which Hark only reads, so they can be switched off but not renamed or deleted. They appear in the Manage Hymnals dialog with a "Built-in" badge.

Other hymnals come as packs that the operator adds with one press. Hark reads the list from `catalogue.json` in the hark-packs repo, downloads the zip, and puts its hymnals in `user-hymnals.db`. `data/build-hymnal-packs.py` builds the packs and the catalogue's `hymnals` list.

---

## Multi-language hymnal families

### What `family` means

The `family` field on a hymnal row groups language versions of the **same numbered collection** under a single label.  Hymns in the same family share identical numbers across every language version, so hymn #125 in the English SDA Hymnal is the same composition as #125 in the Twi or Ewe version.

The first switched-on hymnal of a family (built-in first, then `sort_order`, then name) is the one the hymnal picker shows. The others have no picker entry. When a hymn is open, a switch such as EN, TW or Both shows the same number in the other language, or the two together.

### SDA language versions

| Hymnal | Slug | `language` | Status |
|--------|------|-----------|--------|
| SDA Hymnal (English) | `sda` | `en` | Bundled |
| SDA Hymnal (Twi) | `sda-twi` | `tw` | Hymnal pack `sda-twi` |
| (future languages, e.g. Ewe) | — | `ee`, … | A pack with `family = "sda"` |

The Twi version is the Memeneda Akwanhwefo Nnwom. `data/build-twi-sda-hymnal.py` turns the Rejnac Foundation's `lyrics.json` ([rejnac-foundation/twi-hymnal](https://github.com/rejnac-foundation/twi-hymnal)) into Hark JSON, repairing the stand-in characters that file was typed with, and `build-hymnal-packs.py` packs it as `sda-twi`. Hymns 1 to 695 keep their numbers, apart from 215 to 219, which have no words in the source. Each chorus is stored once, after verse 1, as a `Refrain`, the way the English hymnal stores it.

The Nkekaho supplement (N1 to N44 and NG1 to NG20) comes in the same pack as a hymnal of its own, `sda-twi-nkekaho`, named Nkekaho (SDA Twi). It has no English version, so it has no family and shows in the hymnal picker. Its songs carry `number = null` and keep their code in the title, as in `"N31 · Revive Thy Work O Lord"`. Searching for a code such as N31 or "n 31" puts that song first.

### User-imported hymnals and `family`

User-imported hymnals can participate in a family today by setting the `family` field in the Hark JSON format (see [Format 1: Hark JSON](#format-1-hark-json)).  Any string value is accepted; the built-in `"sda"` label is reserved for the official SDA Hymnal versions.
