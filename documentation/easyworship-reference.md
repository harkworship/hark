# EasyWorship Design Reference

A design-oriented reference on EasyWorship (church presentation software) — its interface, core concepts, terminology, and operator workflow — assembled for the purpose of replicating its model in another presentation app.

## Executive summary

EasyWorship organizes its entire interface around four named areas: a **Schedule Area** (the service "playlist / set list"), a **Resource Area** with exactly five tabbed libraries (Songs, Scriptures, Media, Presentations, Themes), a **Preview Area** (review before going live), and a **Live Area** (current on-screen output). The fundamental mental model is a strict **Preview vs. Live** separation: operators stage and review content in Preview, then explicitly push it to the audience via the **Go Live** command (Page Down), navigating slides and schedule items with arrow keys and toggling clearing controls (text/black/logo) with Ctrl+C / Ctrl+B / Ctrl+L. Content originates from typed entry, drag-and-drop, **CCLI SongSelect** import, and a built-in Bible library of 90+ translations across 32 languages, with scripture text reflowing automatically onto slides. Visual styling is governed by **Themes** — design templates applied per item type (Song, Scripture, Presentation), each settable as a default. Output is multi-monitor capable with **NDI (In & Out, NDI HX3)** and **alpha channel** output for broadcast tools (OBS, vMix, Wirecast). Nearly all findings below are backed by primary EasyWorship documentation (support.easyworship.com, easyworship.com, blog.easyworship.com).

---

## 1. UI layout — panels and positions

**Confidence: High** (multiple primary sources, unanimous votes)

EasyWorship's interface is organized into **four main areas** ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide), [Features](https://easyworship.com/software/features)):

- **Schedule Area** — on the left; builds the service "playlist / set list" of items.
- **Resource Area** — a collapsible section, positioned at the bottom of the interface; contains the tabbed libraries.
- **Preview Area** — review the current selection or a schedule item without affecting live output.
- **Live Area** — on the right; displays the current live output.

The **Resource Area** contains exactly **five tabbed libraries** at the top of the area: **Songs, Scriptures, Media, Presentations, Themes** ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)). Note: "Web," "Audio," and "Feeds" are **sub-categories within the Media tab** (e.g., live video feeds from a camera), not separate top-level tabs.

Items are added to the schedule by **drag and drop** directly from Windows Explorer or from the Resource Area ([Features](https://easyworship.com/software/features), [Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).

The official **"Getting Started"** tutorial (5:07) explicitly covers "the layout and basic functions" — confirming the interface is built around a fixed, learnable panel layout ([Tutorial folder](https://support.easyworship.com/support/solutions/folders/6000214538)).

---

## 2. Core concepts and exact terminology

**Confidence: High** (primary sources, unanimous)

- **Schedule** — a "playlist or 'set list' of items you want to present during your worship service," including songs (with backgrounds), scriptures, PowerPoint slides for the sermon, live camera feeds, mini-movies for offering/illustrations, websites, and more ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).
- **Resources / Resource Library** — searchable, organized media, songs, and scripture you add to the schedule ([Features](https://easyworship.com/software/features)).
- **Preview vs. Live** — Preview lets you review a selection in detail *before it goes live*, without affecting the audience output; Live monitors what is on screen in real time ([Features](https://easyworship.com/software/features), [Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).
- **Go Live** — the explicit command to send the selected content to the live output (bound to Page Down) ([Shortcut Keys](https://support.easyworship.com/support/solutions/articles/24000020383-shortcut-keys-for-easyworship-7)).
- **Slides / stanzas** — individual content frames within an item; songs are divided into labeled slides (Verse 1, Chorus, Intro, Bridge, etc.).

**Building a Schedule** is treated as a distinct core workflow with its own tutorial, "Building A Schedule" (6:36), covering "creating and saving basic service schedules" ([Tutorial folder](https://support.easyworship.com/support/solutions/folders/6000214538)).

---

## 3. Songs

**Confidence: High** (primary sources, unanimous)

**Adding/editing songs** ([Adding and Editing Songs](https://support.easyworship.com/support/solutions/articles/24000020402-adding-and-editing-songs)):

- Open the **New Song** dialog by clicking the **"+" icon** at the bottom of the song list, OR right-click a song under the **Songs tab** in the Resource Area and select **New Song**.
- Enter the song title in the **Title** box.
- In the **Words tab**, type a **label** per slide (e.g., "Verse 1," "Chorus," "Intro") in the label field, then the lyrics for that slide in the song field.
- Add a new slide with **Ctrl+Enter** or the **Add icon** at the bottom-left of the Words tab.

**Schedule-level vs. database editing** — a critical scope distinction ([Adding and Editing Songs](https://support.easyworship.com/support/solutions/articles/24000020402-adding-and-editing-songs), [Individual Song Settings blog](https://blog.easyworship.com/2020/01/17/individual-song-settings)):

- Right-click a song **in the Schedule** > **Edit Item** → opens the **Schedule Editor**; changes apply **only to that instance** and do not affect the database.
- Right-click a song **in the Resource Area Songs tab** > **Edit Song** → **permanently modifies the song database entry**.
- (Schedule edits can optionally be pushed to the database via "Check Schedule for changes.")

**Metadata & copyright** ([Adding and Editing Songs](https://support.easyworship.com/support/solutions/articles/24000020402-adding-and-editing-songs)):

- Managed via the **Inspector** panel, opened by the **Inspector button in the top-right corner of the Song Editor window**.
- An entered **CCLI #** "will automatically appear in each copyrighted song"; the CCLI # appears by default when a song is copyrighted.

**SongSelect / CCLI integration** ([Import from SongSelect](https://support.easyworship.com/support/solutions/articles/24000028111-how-to-import-songs-from-songselect), [Features](https://easyworship.com/software/features)):

- Located in the **Resource Library** under the **Songs tab** (toward the bottom of EasyWorship), in an **"Online"** section where you select **SongSelect**.
- Search via the **search bar**, click the song, then click the **Import** button that appears in the **bottom-right corner** of EasyWorship; a **View in Library** button follows.
- Search **500,000+ licensed worship songs** from inside the app; **lyrics arrive pre-formatted**, and **copyright reporting is handled automatically**.
- Requires an active CCLI SongSelect subscription and EasyWorship 7.4.1.9+; auto-reporting is enabled per song via Integration Settings.

**Global song settings** ([Global Song Settings blog](https://blog.easyworship.com/2019/12/04/global-song-settings-in-easyworship/), [Options docs](https://support.easyworship.com/support/solutions/articles/24000020390-options)):

- Accessed via **Edit menu > Options > Live > Song**; changing them updates **all songs that use default settings** at once (does not override per-song custom settings).
- Default text behavior is **"Resize text to fit element"** (text always fits the slide); operators can switch to **"Do not auto-size text"** for manual sizing.

---

## 4. Scriptures

**Confidence: High** (primary sources, unanimous)

- Scripture lookup lives in the **Scriptures tab** within the Resource Area, with a **Resource Library on the left** from which the operator **selects a Bible version/translation** ([Scriptures docs](https://support.easyworship.com/support/solutions/articles/24000020401-scriptures)).
- **90+ Bible translations across 32 languages**, searchable by book, keyword, or reference, displayed in one **continuous scroll without dropdowns** ([Features](https://easyworship.com/software/features)).
- **Two search modes** toggled by an icon ([Scriptures docs](https://support.easyworship.com/support/solutions/articles/24000020401-scriptures)):
  - **Reference search** (icon looks like a **line list**): auto-completes the book name as you type (e.g., typing "1 The" completes to "1 Thessalonians"; spacebar advances to chapter/verse).
  - **Contextual keyword/phrase search** (icon looks like a **magnifying glass**): type any word or phrase to find passages.
- **Passage-to-slides**: by default EasyWorship **reflows text onto a new slide when the maximum text area is filled**. Alternatively, force one verse per slide via **Edit > Options > Live > Scripture** by checking **"Break on new verse"** ([Scriptures docs](https://support.easyworship.com/support/solutions/articles/24000020401-scriptures), [Scripture Options blog](https://blog.easyworship.com/2019/05/08/easyworship-scripture-options-explained)).

---

## 5. Slides & live operation

**Confidence: High** (primary sources; note shortcut claim [7] was 2-1 but verifier-confirmed verbatim)

**Preview vs. Live behavior** ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)):

- **Double-clicking** an item in the **Preview Area** sends it to the live output immediately.
- The **Live Area** shows the current live output; advance through slides using **on-screen forward/back arrow buttons** or **shortcut keys**.
- Forward/back navigation **within the Preview Area does not advance live output** — staging is decoupled from broadcast.

**Live navigation shortcuts (EW7)** ([Shortcut Keys](https://support.easyworship.com/support/solutions/articles/24000020383-shortcut-keys-for-easyworship-7)):

| Key | Action |
|-----|--------|
| **Page Down** | **Go Live** command (sends selected content to live output) |
| **Down Arrow** | Selects the Next Slide |
| **Up Arrow** | Selects the Previous Slide |
| **Home** | Selects the First Slide |
| **End** | Selects the Last Slide |
| **Right Arrow** | Selects the Next Schedule Item |
| **Left Arrow** | Selects the Previous Schedule Item |

Key design point: arrow keys **select** (stage) — they do not themselves go live; **Page Down** is the explicit publish action.

**Clearing / blanking controls (EW7, Show Control mode)** ([Shortcut Keys](https://support.easyworship.com/support/solutions/articles/24000020383-shortcut-keys-for-easyworship-7)):

| Key | Action |
|-----|--------|
| **Ctrl+C** | Toggles text on the live output on/off |
| **Ctrl+B** | Toggles Black Screen on/off |
| **Ctrl+L** | Toggles the Logo on/off |

(Note: in Editor mode these same chords behave conventionally — e.g., Ctrl+C copies. The clearing behavior applies in Show Control mode.)

---

## 6. Themes / templates

**Confidence: High** (primary sources, unanimous)

- **Themes** are **design templates** applied to **three distinct item types: Songs, Scriptures, and Presentations** ([About Themes](https://support.easyworship.com/support/solutions/articles/24000020403-about-themes)).
- EasyWorship distinguishes **per-type themes** — **Song Theme, Scripture Theme, Presentation Theme** — each of which can be set as a **default** via the **"Set as Default <Song/Scripture/Presentation> Theme"** action ([About Themes](https://support.easyworship.com/support/solutions/articles/24000020403-about-themes)).
- Themes carry background and font styling; the default text auto-fit behavior ("Resize text to fit element" vs. "Do not auto-size text") is configurable per the global font options ([Options docs](https://support.easyworship.com/support/solutions/articles/24000020390-options)).

---

## 7. Outputs / monitors

**Confidence: High** (primary source corroborated by third-party vMix docs)

([Features](https://easyworship.com/software/features)):

- **Multiple simultaneous outputs** — send to projectors, confidence monitors, and the livestream at the same time.
- **NDI Support** — NDI **In & Out**, including **NDI HX3**.
- **Alpha channel output** for broadcast software — compatible with **OBS, vMix, and Wirecast** (NDI send/receive between vMix and EasyWorship independently documented by vMix).
- Note: an earlier EW7 limitation (couldn't do NDI + screen output simultaneously) was resolved via update and no longer applies.

---

## 8. Media

**Confidence: High** (primary source)

- The **Media tab** in the Resource Area covers images, videos, audio, **live video feeds** (e.g., camera), and **web pages** ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).
- The **Presentations tab** handles imported **PowerPoint** content for sermons ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).
- Schedules can include "a mini-movie for offering or a sermon illustration, a website, and lots of other options" alongside songs and scriptures ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).

---

## 9. Schedules

**Confidence: High** (primary sources, unanimous)

- The **Schedule** is the service's ordered playlist/set list (see §2).
- Items are added by **drag and drop** from the Resource Area or Windows Explorer, or by double-click/preview workflows ([Features](https://easyworship.com/software/features)).
- **Building and saving** a schedule is a documented core workflow ("Building A Schedule" tutorial, 6:36) ([Tutorial folder](https://support.easyworship.com/support/solutions/folders/6000214538)).
- Schedule items can be edited per-instance via **Edit Item** (Schedule Editor) without altering the database (see §3).

---

## 10. Keyboard shortcuts & operator ergonomics

**Confidence: High** (primary source)

The operator's fast-live model relies on a small, consistent key set ([Shortcut Keys](https://support.easyworship.com/support/solutions/articles/24000020383-shortcut-keys-for-easyworship-7)):

- **Publish:** Page Down (Go Live).
- **Slide stepping:** Down/Up arrows (next/previous slide), Home/End (first/last slide).
- **Item stepping:** Right/Left arrows (next/previous schedule item).
- **Clearing:** Ctrl+C (text), Ctrl+B (black), Ctrl+L (logo).

The ergonomic philosophy: **selection is reversible and silent; going live is an explicit, deliberate keystroke**, so the operator can pre-stage upcoming content while a different slide is broadcast.

---

## Refuted claims (transparency)

- The research question posited separate top-level Resource tabs for **Web, Audio, and Themes/Feeds**. This was **not** confirmed: the Resource Area has exactly **five** top-level tabs (Songs, Scriptures, Media, Presentations, Themes). "Web," "Audio," and live "Feeds" are **sub-categories inside the Media tab**, not separate libraries ([Quick Start Guide](https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide)).
- An older claim that EasyWorship **could not output NDI and a screen simultaneously** was found to be **outdated** (a ~5-year-old EW7 issue resolved by a later release) and is therefore not carried as a current limitation.
- Minor version/UI nuances: EW6 merged Preview + Live into a single "Live Preview Area," whereas EW7 documents them as distinct areas. The SongSelect "Import" button was in the upper-right in older v6 UI vs. bottom-right in current docs. These reflect version drift, not contradictions.

---

## Implications for cloning the UI/workflow

1. **Adopt the four-area frame.** Schedule (left), Resource Area (bottom, collapsible, tabbed), Preview, and Live (right). This is the load-bearing spatial metaphor; operators learn it first.
2. **Enforce Preview/Live separation as a hard contract.** Staging must never affect the broadcast. Provide an explicit, single-action publish (the "Go Live" equivalent of Page Down) distinct from selection/stepping.
3. **Model two navigation axes.** Vertical (slides within an item) and horizontal (items within the schedule), mapped to up/down and left/right respectively, plus Home/End for slide extremes. Keep selection silent.
4. **Provide first-class clearing controls.** Toggle text, black screen, and logo independently — these are essential live "panic"/transition tools and deserve dedicated shortcuts.
5. **Separate instance edits from library edits.** Mirror the **Edit Item (schedule-scoped) vs. Edit Song (database-scoped)** distinction; it prevents accidental permanent changes and is a core trust feature.
6. **Treat themes as per-type templates with defaults.** Distinct Song / Scripture / Presentation themes, each with a settable default, decouple content from styling.
7. **Build auto-fit text and scripture reflow.** Default to "resize text to fit," with an opt-out for manual sizing, and reflow long scripture passages across slides with an optional "break on new verse" mode.
8. **Integrate a licensed song service and a multi-translation Bible.** SongSelect-style import (search → import, pre-formatted lyrics, auto copyright reporting) and a 90+ translation continuous-scroll scripture browser with dual reference/keyword search modes.
9. **Plan broadcast output from day one.** Multiple simultaneous outputs, NDI in/out, and alpha-channel output to OBS/vMix/Wirecast are expected by modern church AV teams.
10. **Make the schedule the spine.** Drag-and-drop assembly, save/reorder, and per-instance editing are the daily workflow.

---

## Sources

- EasyWorship Quick Start Guide — https://support.easyworship.com/support/solutions/articles/24000020385-quick-start-guide
- EasyWorship Features — https://easyworship.com/software/features
- Getting Started / tutorial folder — https://support.easyworship.com/support/solutions/folders/6000214538
- Shortcut Keys for EasyWorship 7 — https://support.easyworship.com/support/solutions/articles/24000020383-shortcut-keys-for-easyworship-7
- Adding and Editing Songs — https://support.easyworship.com/support/solutions/articles/24000020402-adding-and-editing-songs
- How To Import Songs From SongSelect — https://support.easyworship.com/support/solutions/articles/24000028111-how-to-import-songs-from-songselect
- Scriptures — https://support.easyworship.com/support/solutions/articles/24000020401-scriptures
- About Themes — https://support.easyworship.com/support/solutions/articles/24000020403-about-themes
- Options — https://support.easyworship.com/support/solutions/articles/24000020390-options
- Global Song Settings (blog) — https://blog.easyworship.com/2019/12/04/global-song-settings-in-easyworship/
- Individual Song Settings (blog) — https://blog.easyworship.com/2020/01/17/individual-song-settings
- EasyWorship Scripture Options Explained (blog) — https://blog.easyworship.com/2019/05/08/easyworship-scripture-options-explained
