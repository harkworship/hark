# Hymnal Import Formats

Hark ships with two built-in song collections (see [Bundled Collections](#bundled-collections)) and lets you add your own hymnals via the **Manage Hymnals** dialog (Songs tab → folder-import icon next to the hymnal picker). Three on-disk formats are accepted.

## Overview

User-imported hymnals are stored in SQLite alongside the built-in data:

```
<app-local-data>/hymnals/user-hymnals.db
```

Built-in hymnals are compiled into the app bundle and are read-only — they cannot be renamed or deleted. User-imported hymnals can be renamed or deleted at any time from the Manage Hymnals dialog.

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
| `<songbook entry="N">` | First numeric entry used as the hymn number |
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
- Only the **first numeric `songbook` entry** is used as the hymn number; non-numeric entries are ignored.

### Import behavior

- **`name` prompt**: the dialog pre-fills it from the zip filename stem (title-cased); you can edit before importing.
- Per-file parse failures are skipped and counted; up to 20 error messages are shown in the import result, with a summary for any beyond that.

---

## Managing Hymnals

Open the Manage Hymnals dialog from the Songs tab by clicking the folder-import icon next to the hymnal picker.

- **Rename**: click the pencil icon on any user hymnal, type a new name, press Enter or click the checkmark to confirm.
- **Delete**: click the trash icon, then click the red **Confirm** button that appears (auto-resets after 3 seconds if you change your mind).
- **Deleting a hymnal does not break schedule items.** Schedule items snapshot their section text at the time they are added to the schedule; deleting the source hymnal leaves existing schedule entries intact.

---

## Bundled Collections

Hark ships with four read-only hymnals:

| Hymnal | Slug | Source | License / posture |
|--------|------|--------|---------|
| **SDA Hymnal** | `sda` | [ariseforgod/adventist_hymnal](https://github.com/ariseforgod/adventist_hymnal) community dataset | Public-domain typesetting |
| **Popular Hymns** | `popular` | [Open Hymnal Project](http://www.openhymnal.org/) | Public domain |
| **SDA Hymnal (Twi)** | `sda-twi` | [twisdahymnal.com](https://twisdahymnal.com) (public site) | Twi translation of the SDA Hymnal; bundled for church use |
| **Nkekaho** | `nkekaho` | [twisdahymnal.com](https://twisdahymnal.com) (public site) | Twi-only SDA supplements; bundled for church use |

These are compiled into the app bundle and cannot be modified or deleted. They appear in the Manage Hymnals dialog with a "Built-in" badge.

---

## Multi-language hymnal families

### What `family` means

The `family` field on a hymnal row groups language versions of the **same numbered collection** under a single label.  Hymns in the same family share identical numbers across every language version, so hymn #125 in the English SDA Hymnal is the same composition as #125 in the Twi or Ewe version.

### SDA language versions

The bundled database contains the English SDA Hymnal plus its Twi version, both sharing `family = 'sda'`:

| Hymnal | Slug | `language` | Status |
|--------|------|-----------|--------|
| SDA Hymnal (English) | `sda` | `en` | Bundled |
| SDA Hymnal (Twi) | `sda-twi` | `tw` | Bundled |
| (future languages, e.g. Ewe) | — | `ee`, … | Follow the same pattern |

Both versions cover the same 695 hymn numbers, so hymn #125 is the same composition in either language.  The Twi version ships via `bun run download:twi-hymnal`, which scrapes [twisdahymnal.com](https://twisdahymnal.com) into `data/sources/twi-hymnal.json`, and `data/build-bible-db.ts` imports it as the `sda-twi` row.  Future language versions follow the same pattern: produce a `data/sources/<lang>-hymnal.json` in the hymn-source shape (`{number, title, sections:[{label, kind, lines}]}`), then add a guarded `hymnals` row + `importHymns` call with `family = 'sda'` and the new `language` code.

Note that **Nkekaho** (slug `nkekaho`) is a separate bundled **Twi-only** supplement collection (the N/NG codes on twisdahymnal.com).  It has no English counterpart, so it is *not* part of the `sda` family and its songs carry `number = null` (the original `N#`/`NG#` code is kept in the title, e.g. `"N1 · …"`).  It is produced by the same `download:twi-hymnal` run into `data/sources/nkekaho-hymnal.json`.

### Future quick-switch design intent

Because all members of a family share matching hymn numbers, the app will be able to offer a language-version toggle directly on the hymn detail view: switching from English to Twi loads hymn #N from the `tw` row without a separate search.  This is a **planned capability** — the UI toggle is not yet implemented.

### User-imported hymnals and `family`

User-imported hymnals can participate in a family today by setting the `family` field in the Hark JSON format (see [Format 1: Hark JSON](#format-1-hark-json)).  Any string value is accepted; the built-in `"sda"` label is reserved for the official SDA Hymnal versions.
