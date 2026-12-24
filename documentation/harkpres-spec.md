# .harkpres 3 and PowerPoint conversion

Status: Parts 1 and 2 shipped in #74, #76 and #77. The native converter in Part 3 lands with the `hark-pptx` crate. The readable pass (Part 4), re-conversion, the import report UI and convert-only import (Rollout step 4) come in later PRs. Written 2026-11-22 against main 576bd51.

This spec covers three things:

1. Version 3 of the `.harkpres` file format.
2. How Hark keeps decks on disk inside the app.
3. How a `.pptx` file becomes a `.harkpres`, including the readable pass that fixes small text.

## Goals

- Every `.pptx` becomes a real `.harkpres` deck that can be edited. Hark never screenshots a slide, never streams one, and never uses PowerPoint to render one during import.
- Files are as small as they can be, and decks open and change slides fast.
- A converted deck looks like the original. Where it can't, the import report says so, per slide.
- A converted deck is easy to read on a projector without anyone zooming by hand.
- All of it happens automatically. Any `.pptx` that reaches Hark gets converted to `.harkpres`, made readable and saved, with no questions asked. That covers the file picker, drag and drop onto the library, schedule or Program. The report is there to read but never needs confirming.

Not in scope here: writing `.pptx` back out, live collaboration, the Studio's editing UI, and converting on the phone remote. Conversion runs only in the desktop app.

## Where things stand today

- `src-tauri/src/commands/pptx.rs` drives PowerPoint over COM on Windows and shows each slide as a PNG. This path goes away for import (see [Rollout](#rollout)).
- `src-tauri/src/commands/presentations.rs` converts OOXML into Hark slides. It handles theme colours, placeholder inheritance, runs, gradients and groups. It is missing tables, charts, SmartArt, autofit, spacing, insets, most shape outlines, notes, transitions and media.
- `src/lib/presentation-files.ts` writes `.harkpres` 2. It's a single JSON file, indented, with every image inlined as base64. Imports skip both the migration and the version check.
- Every deck in the library sits in one file, `presentations-library.json`, base64 images included, and the whole file is rewritten on each save.

## Design rules

These come from the "light and fast" goal. Each section below follows them.

1. **No base64 anywhere.** Media are separate files, both inside `.harkpres` and on disk, and they're referenced by name.
2. **Media are content-addressed.** A file's name is its hash, so a picture used on 30 slides, or in 5 decks, is stored once.
3. **Media are sized for use.** Hark never keeps more pixels than a 4K output can show, and re-encodes to the smallest sensible format.
4. **The file holds no thumbnails, previews or caches.** Hark makes those on each machine and caches them there.
5. **JSON is sparse and compact.** No indentation, numbers rounded, and any field equal to its default is left out.
6. **The library never unpacks a zip to show a slide.** `.harkpres` is only for moving decks between machines. In the app, a deck is a folder of plain files.
7. **Nothing is lost in conversion.** The output is native vector shapes and text. The only bitmaps in a converted deck are pictures the author put in the deck. Objects Hark can't rebuild (OLE objects and equations) use the preview picture PowerPoint itself stored inside the file, and the report flags them.

## Part 1: The `.harkpres` 3 file

### Container

A `.harkpres` 3 file is a zip archive:

```
mimetype            stored, first entry, contents "application/vnd.hark.presentation"
manifest.json       deflate, the format version and what the file holds
deck.json           deflate, the deck
media/<hash>.<ext>  stored (already compressed)
fonts/<hash>.<ext>  deflate, .ttf, .otf or .ttc
```

- `mimetype` comes first and is stored uncompressed, so its text sits at byte 38 and a reader can identify the file without unzipping anything (the same trick EPUB and ODF use).
- Media are stored, not deflated, because JPEG, WebP, MP4 and the other media types are already compressed and deflating them again only costs time.
- `<hash>` is the first 16 hex characters of the SHA-256 of the file's bytes. Two identical files share a name and are stored once.
- Hark writes no other entries. A reader ignores the ones it doesn't know and never extracts them.

How to tell versions apart: a file whose first character is `{` is the version 2 JSON, and anything else is opened as a version 3 zip. Hark keeps reading version 2 and only writes version 3.

### manifest.json

A reader looks here first, before it reads the deck.

```ts
interface Manifest {
  format: "harkpres"
  version: 3
  /** Lowest reader version that can show this deck correctly. */
  minReader: 3
  /** The Hark that wrote the file, e.g. "0.9.2". */
  app: string
  /** Fonts packed in fonts/. */
  fonts: FontRef[]
  media: { file: string; kind: "image" | "video" | "audio"; bytes: number }[]
}
```

`media` is there for people and tools. Hark itself goes by the entries in the zip.

Version rules:

- A reader opens a file if `minReader` is no higher than its own version. It keeps deck fields it doesn't know about and writes them back unchanged. A kind of slide element it doesn't know makes the whole deck unreadable to it, so a new kind raises the versions.
- A reader refuses a file whose `minReader` is higher than its own version, with the message "This deck was made with a newer Hark. Update Hark to open it."
- `minReader` only goes up when old readers would show the deck wrongly, not merely with less detail.

### deck.json

This is the `Presentation` in `src/types/presentation.ts` as compact JSON in UTF-8, the same object the app keeps on disk, with two differences: pictures, videos and sounds are named `media/<hash>.<ext>`, and `source` is left out, because it points at files on one computer. Its own `version` is the version of the deck inside (2), not of the file, and a reader refuses a deck with a higher one in the same words as above.

All positions are in the 1920×1080 design space that Hark already uses. The converter rounds positions and sizes to 0.1 px, writes 8-character base36 ids and leaves out most fields that are off. Decks made in the Studio keep the numbers they were given and have UUIDs. A reader takes both. It gives the deck itself a new id when it opens the file.

### Changes from version 2

The existing types in `src/types/presentation.ts` stay. Version 3 adds the following. Three fields are planned and not in the code yet: `readable`, `focus` and `origin.continues` on a slide. They belong to the readable pass (Part 4).

Media references:

```ts
/** "media/<hash>.<ext>" in the file, "deck-media/<hash>.<ext>" in the app. */
type MediaRef = string
```

Every picture, video and sound in the file is a `MediaRef`, whichever field names it: `src` on a picture, `path` (and `src`) on a video or sound, `image` on a picture bullet. A local path is turned into one on export, because video files now travel in `media/`. Data URLs become files on export and import and are never written again. A file that is gone, or that isn't in Hark's own media folders, stays out, and the operator is told how many.

Shared element fields:

```ts
interface SlideElementBase {
  // ...the existing fields
  /** What the element is for. The readable pass and the stage display use it. */
  role?: "title" | "subtitle" | "body" | "caption" | "footer" | "date" | "slideNumber" | "decor"
  /** Text for screen readers and search. */
  alt?: string
}
```

Text:

```ts
interface TextElement {
  // ...the existing fields
  /** none: text keeps its size and may overflow. shrink: text shrinks to fit the box. grow: the box grows to fit the text. Default none. */
  fit?: "none" | "shrink" | "grow"
  /** Smallest size shrink may reach, in px. Default 0 (no limit). */
  minFontSize?: number
  /** Padding inside the box, in px. Default 14.4 left and right, 7.2 top and bottom (PowerPoint's defaults). */
  inset?: { l: number; t: number; r: number; b: number }
  columns?: { count: number; gap: number }
  vertical?: "horz" | "vert" | "vert270"
}

interface TextParagraph {
  // ...the existing fields
  /** Line height as a multiple of the font size, or { px } for an exact value. */
  lineHeight?: number | { px: number }
  fontSize?: number // px; set when every run is smaller than the element size, so the line is measured from it
  spaceBefore?: number // px
  spaceAfter?: number  // px
  /** Indent level 0 to 8. */
  level?: number
  indent?: number      // px, left edge of the text
  hanging?: number     // px, where the bullet sits relative to indent
  bullet?: { char?: string; auto?: "arabicPeriod" | "alphaLcParen" | string; color?: string; size?: number; font?: string; image?: MediaRef }
}

interface TextRun {
  // ...the existing fields
  strike?: boolean
  baseline?: number    // percent, positive is superscript
  highlight?: string
  link?: { slide: number } | { url: string }
}
```

Shapes. A shape keeps its PowerPoint preset name so the Studio can still offer the same handles, and it also carries a ready-made outline so the renderer never has to compute one:

```ts
interface ShapeElement {
  // ...the existing fields; shape gains "path"
  shape: "rect" | "ellipse" | "line" | "path"
  /** PowerPoint preset, e.g. "chevron", "wedgeRoundRectCallout". */
  preset?: string
  /** Preset adjust values, e.g. { adj: 25000 }. */
  adjust?: Record<string, number>
  /** SVG path data in a box of w×h. Present when shape is "path". The Studio stretches it when the box is resized. */
  path?: string
  /** Arrowheads for lines and open paths. */
  head?: Arrow
  tail?: Arrow
  dash?: "solid" | "dash" | "dot" | "dashDot" | "longDash"
  /** Shape text, as in PowerPoint where any shape can hold text. */
  text?: Omit<TextElement, keyof SlideElementBase | "type">
}
type Arrow = { type: "triangle" | "stealth" | "diamond" | "oval" | "arrow"; w: "sm" | "med" | "lg"; len: "sm" | "med" | "lg" }
```

Tables:

```ts
interface TableElement extends SlideElementBase {
  type: "table"
  cols: number[]   // column widths, px
  rows: number[]   // minimum row heights, px
  cells: (TableCell | null)[][] // null where a span covers the cell
  /** Row and column banding from the table style, already resolved into each cell's own fill. Kept only so the Studio can restyle the table. */
  style?: { firstRow?: boolean; bandRows?: boolean; firstCol?: boolean }
}
interface TableCell {
  text: Omit<TextElement, keyof SlideElementBase | "type">
  fill?: string
  borders?: { t?: Line; r?: Line; b?: Line; l?: Line }
  span?: { cols?: number; rows?: number }
}
type Line = { color: string; width: number; dash?: ShapeElement["dash"] }
```

Charts. Hark draws these itself as SVG, from the values cached in the file:

```ts
interface ChartElement extends SlideElementBase {
  type: "chart"
  kind: "bar" | "column" | "line" | "area" | "pie" | "doughnut" | "scatter"
  stacked?: "none" | "stacked" | "percent"
  categories: string[]
  series: {
    name: string
    values: (number | null)[]
    color: string
    /** A colour of its own for each slice or bar, in the order of values. null takes the usual one. */
    pointColors?: (string | null)[]
    labels?: boolean
    /** Where each value sits across a scatter chart. */
    x?: (number | null)[]
  }[]
  title?: string
  legend?: "none" | "top" | "right" | "bottom" | "left"
  axes?: { valueMin?: number; valueMax?: number; gridlines?: boolean; format?: string }
  font: { family: string; size: number; color: string }
}
```

Audio, and file previews:

```ts
interface AudioElement extends SlideElementBase {
  type: "audio"
  /** The sound file. */
  path?: MediaRef
  /** A direct URL, for a sound that has no path. */
  src?: string
  autoplay?: boolean
  loop?: boolean
  /** The speaker icon shows on screen only if true. Default false. */
  visible?: boolean
}
/** An object Hark can't rebuild, shown with the preview picture stored in the .pptx. */
interface PreviewElement extends SlideElementBase {
  type: "preview"
  src: MediaRef
  what: "ole" | "equation" | "ink" | "other"
}
```

Slides:

```ts
interface Slide {
  // ...the existing fields
  /** Speaker notes as plain paragraphs. */
  notes?: string[]
  /** Sections in PowerPoint's Slide Sorter. */
  section?: string
  /**
   * Changes the readable pass made, by element id. Elements not listed keep
   * their original layout. Present only when the pass changed something.
   */
  readable?: {
    on: boolean
    els: Record<string, Partial<Pick<SlideElement, "x" | "y" | "w" | "h" | "hidden">> & {
      fontScale?: number
      /** Contrast fixes. */
      effect?: TextEffect
      adjust?: ImageAdjust
    }>
    /** Contrast bands added behind text, drawn under the element they belong to. */
    bands?: { for: string; color: string; opacity: number }[]
  }
  /** Which PowerPoint slide this came from, so a re-conversion can match it. */
  origin?: {
    /** The slide's p:sldId id. It doesn't change when slides are reordered in PowerPoint. */
    sldId: number
    /** Hash of the slide part, its layout and its media, as of the last conversion. */
    hash: string
    /** True once the slide has been edited in Hark. */
    edited?: boolean
    /** Set on slides the readable pass added: the sldId of the slide they continue. */
    continues?: number
  }
  /** Areas the operator can zoom the output to, in design px. */
  focus?: { name: string; x: number; y: number; w: number; h: number }[]
}
```

The readable layout is stored as a small set of changes laid over the original, not as a second copy of the slide. Turning it off brings back the original exactly.

Fonts:

```ts
interface FontRef {
  family: string
  weight: number
  style: "normal" | "italic" | "oblique"
  file: string // "fonts/<hash>.ttf"
}
```

Export packs whole font files, never cut down to the letters used, so the deck can still be edited on the other computer. For each family the deck names:

- Fonts Hark ships and the generic CSS names stay out, because every Hark has them.
- A face goes in only if its OS/2 `fsType` allows it: neither restricted (0x0002) nor preview-and-print (0x0004).
- A family whose files add up to more than 30 MB stays out.
- The operator is told which families stayed out and why: the licence, the size, or Hark couldn't find the font.

### Size limits for readers

A reader refuses a file that goes over any of these (`src-tauri/crates/decks/src/import.rs`):

| Limit | Value |
|---|---|
| Entries in the zip | 10,000 |
| `mimetype` | 256 bytes |
| `manifest.json` | 4 MB |
| `deck.json` | 64 MB |
| `deck.json`, media and fonts together, unpacked | 8 GB |
| Slides | 2,000 |
| Elements on a slide | 5,000 |
| A version 2 JSON file | 512 MB |

It also refuses an entry that unpacks to more than its header says, and a font entry that doesn't start like a font.

Entry names never become paths. A reader only takes `media/` and `fonts/` entries named `<16 hex>.<ext>` with a type Hark knows, ignores every other name, and files each one under the hash of the bytes it read. If two entries have the same name, the first one counts.

A picture of more than 64 million pixels stays out while the rest of the deck comes in, and the operator is told how many did. Its size is read from its header (`src-tauri/crates/decks/src/pixels.rs`). A picture whose size Hark can't read there comes in as it is. That includes every SVG, which has no pixels, and every TIFF, which only macOS shows.

Slides, elements and pixels aren't counted in a version 2 file. The converter has its own limits for a `.pptx` (see [Pipeline](#pipeline)).

## Part 2: How decks are kept in the app

```
<app_local_data>/decks/index.json          one line of metadata per deck
<app_local_data>/decks/<id>/deck.json      the deck, same schema as the file
<app_local_data>/deck-media/<hash>.<ext>   shared by every deck
<app_local_data>/fonts/<hash>.<ext>        shared by every deck
<app_cache>/thumbs/<id>/<slideId>-<rev>.webp
```

- `index.json` holds the id, title, slide count, `updatedAt`, `origin.kind` and the cover slide id for each deck. The library opens from this file alone.
- Saving writes only the deck that changed. Hark writes to `deck.json.tmp`, fsyncs it, then renames it over `deck.json`, so a crash never leaves a half-written deck. Saves are throttled to one every 500 ms per deck while editing.
- Media are kept as long as any deck, schedule, theme or live screen names them. A sweep at start-up, run off the main thread, removes files nothing names that are more than a day old.
- On screen, a `MediaRef` becomes an asset URL for the shared file. Images are never held as strings in JavaScript memory.
- Before a slide goes on air, Hark calls `decode()` on that slide's images and on the next slide's, so a transition never flashes.
- Exporting zips `deck.json` with the media and fonts it names. Importing unzips into the shared folders, skipping any hash already there.
- Thumbnails are generated on demand at 320 px wide, cached, and keyed by a slide revision counter so edits replace them.

Hark moves the existing library over once at start-up: it splits `presentations-library.json` into deck folders, turns each data URL into a media file, and then renames the old file to `presentations-library.v2.json` as a backup.

## Part 3: Converting a `.pptx`

### Pipeline

The conversion happens in two stages. Rust does everything that doesn't need text measured. The webview then measures text with the real fonts, which Rust can't do without bundling a text shaper.

```
Rust (one command, off the main thread)
  1  open the zip and apply the converter's limits
  2  read presentation.xml, the theme, masters and layouts
  3  convert the slides in parallel (rayon)
  4  re-encode media in parallel and write them to deck-media/
  5  unpack embedded fonts and write them to fonts/
  6  write decks/<id>/deck.json and a draft report
Webview
  7  load the deck's fonts and measure text
  8  apply PowerPoint autofit that wasn't cached in the file
  9  run the readable pass
  10 save, finish the report, show the deck
```

The limits in step 1 are in `src-tauri/crates/pptx/src/pkg.rs`. A file may be up to 2 GB and unpack to 4 GB, in no more than 50,000 parts. One that unpacks to over 64 MB may not be more than 100 times its packed size. One part may be 1 GB, or 64 MB if it is XML. A deck may have 2,000 slides, a slide 5,000 elements and a picture 64 megapixels.

Hark reads the `.pptx` where it is and never copies or keeps it. Only its name and hash stay with the deck, in `origin`. Once step 6 finishes, the converted deck is all there is.

Hark shows the deck as soon as step 6 finishes, with a "Making it readable" note on the deck until step 10.

### Units

- 1 px in design space is 6,350 EMU on a 16:9 deck (12,192,000 EMU wide). On standard 16:9 and 4:3 decks, 1 pt equals 2 px.
- A 4:3 deck is scaled to 1080 px tall and centred, with the content spanning x 240 to 1680. The slide background fills the full 1920 px width. Other slide sizes are scaled to fit 1920×1080 and centred the same way.
- Angles in 60,000ths of a degree become degrees. Percentages in 1,000ths become fractions.

### Theme, masters and layouts

- Theme colours resolve with every modifier PowerPoint uses: `lumMod`, `lumOff`, `shade`, `tint`, `satMod`, `alpha`, `hueMod`, `comp`, `inv` and `gray`. The converter already handles some of these.
- Shape style references (`a:fillRef`, `a:lnRef`, `a:effectRef` and `a:fontRef`) resolve through the theme's format scheme. Many decks style their shapes only this way, and the current converter ignores it.
- Placeholder inheritance goes slide, then layout, then master, then the master's text styles, for each of the nine paragraph levels.
- Background and decorative shapes:
  - Anything on the master that every slide shows becomes part of the Hark master.
  - Anything from a layout, or on a master some slides hide (`showMasterSp="0"`), is copied onto those slides as locked elements with `role: "decor"`.
  - Copying costs almost nothing because media are shared by hash.
- Placeholders of type `ftr`, `dt` and `sldNum` get roles `footer`, `date` and `slideNumber`. Slide number fields are filled in with the real number.

### What converts to what

Each feature has a status:

- **Exact** looks the same.
- **Close** looks nearly the same, and the difference is listed in the report only in detail view.
- **Flagged** looks different, and the report shows a warning on that slide.

| PowerPoint | `.harkpres` | Status |
|---|---|---|
| Text boxes and placeholders | `text` with runs, paragraphs, levels | Exact (with the same font) |
| `normAutofit` with cached `fontScale` and `lnSpcReduction` | font sizes and line spacing scaled by those values, `fit: "shrink"` | Exact |
| `normAutofit` without cached values | `fit: "shrink"`, sized in step 8 | Close |
| `spAutoFit` | `fit: "grow"` | Exact |
| Insets, columns, vertical text, anchoring | `inset`, `columns`, `vertical`, `vAlign` | Exact |
| Line spacing, space before and after | paragraph fields | Exact |
| Bullets: character, auto-number, colour, size, picture | `bullet` | Exact |
| Hyperlinks to slides or URLs | `link` | Exact |
| Text shadow, glow, outline | `effect`, or `shadow` and `outline` | Close |
| WordArt transforms (`prstTxWarp`), 3D text, reflection | plain text with the same font and fill | Flagged |
| Preset shapes (all 187) | `path` from the preset formulas, with `preset` and `adjust` kept | Exact |
| Custom geometry (`custGeom`) | `path` | Exact |
| Solid, gradient, picture and pattern fills | `fill`, `fillGradient`, image fill, pattern as a small tiled image | Exact, except pattern fills, which are Close |
| Lines: width, dash, caps, arrowheads | `stroke`, `dash`, `lineCap`, `head`, `tail` | Exact |
| Connectors | `path` with arrowheads | Exact |
| Groups, nested groups, flips and rotation | flat elements sharing the outer `groupId`, transforms baked in | Exact |
| Pictures, crops (`srcRect`), alpha | `image` with `crop` and `opacity` | Exact |
| Picture recolour: grayscale, duotone, brightness, contrast | `filter` and `adjust` | Close |
| Picture shapes (picture in a circle and so on) | `frame` when it matches; otherwise the shape's `path` with an image fill | Exact |
| SVG pictures (`asvg:svgBlip`) | the SVG itself, minified | Exact |
| EMF and WMF pictures | SVG, converted by Hark | Close; Flagged if a record isn't supported, and then Hark rasterises the picture itself at its displayed size |
| Tables, merged cells, table styles | `table` with styles resolved into each cell | Exact |
| Charts of the seven kinds in the schema | `chart`, drawn from cached values | Close |
| Other chart kinds (radar, stock, surface, combo) | the nearest kind; combo charts use their first type | Flagged |
| Charts with gradient, pattern or picture fills, or a doughnut with several rings | plain colours; the first ring | Flagged |
| SmartArt with its stored drawing (`dsp:drawing`) | shapes and text, grouped | Exact |
| SmartArt without a stored drawing | a bulleted text box built from its data | Flagged |
| Embedded and linked video and audio | `video` and `audio`, with the file in `media/` | Exact for embedded files. Flagged for linked files, which point outside the deck. |
| OLE objects, equations, ink | `preview` using the picture stored in the file | Flagged |
| Speaker notes | `notes` | Exact |
| Hidden slides | `hidden` | Exact |
| Sections | `section` | Exact |
| Slide transitions | the nearest Hark transition; a plain fade is a crossfade, a fade through black is a fade; morph and the 3D transitions become crossfade | Close or Flagged |
| Entrance animations (appear, fade, fly in, zoom, wipe, split) and their triggers | `animation`, with `trigger: "click"` for on-click | Close |
| Emphasis, exit and motion-path animations | dropped | Flagged |
| Comments, macros, custom XML | dropped | not reported |

### Preset shapes

PowerPoint defines its 187 preset shapes in `presetShapeDefinitions.xml` (ECMA-376 Part 1, Annex D) as small formula programs. The converter ships those definitions as a build-time table and evaluates them with the shape's adjust values to produce SVG path data. This replaces today's rule of turning every unknown shape into a rectangle. The same evaluator handles `custGeom`.

### Media

Each picture is processed once per hash, in parallel:

1. Decode it, then apply the crop if the crop removes more than 10% of the picture (the crop is then dropped from the element).
2. Work out the largest size it's shown at on any slide, and cap it at twice that (for a 4K output), up to 3840 px on the long side. Never upscale.
3. Encode it:
   - Photos with no transparency become JPEG at quality 82.
   - Pictures with transparency or fewer than 256 colours become lossless WebP.
   - Animated GIFs stay as they are.
4. If the result is larger than the original bytes, keep the original.
5. Hash the result and write it to `media/`. If the hash already exists, skip the write.

Video and audio are copied as they are. Hark doesn't transcode them. A format the webview can't play, such as WMV, is Flagged and keeps its poster frame from the file.

Everything here uses the `image` crate. There's no C dependency.

### Fonts

- Embedded fonts (`p:embeddedFontLst`, `.fntdata` parts) are de-obfuscated using the method in ECMA-376 Part 2. They are then written whole to `fonts/`. A font marked restricted is left out. So is one the file kept only some letters of, because deck fonts are shared and it would drop letters in every other deck.
- A font that isn't embedded and isn't installed falls back to a metric-compatible substitute when there is one: Calibri to Carlito, Cambria to Caladea, Arial to Liberation Sans, Times New Roman to Liberation Serif. Hark bundles those four families. Any other missing font falls back to the theme's minor font, and is Flagged.
- The report names every font that was substituted.

### Text measuring, in the webview

Hark measures text in a hidden DOM container that uses the same CSS the renderer uses, with the deck's fonts loaded through `FontFace`. That way what's measured is what shows.

- `fit: "shrink"` without cached values: binary-search the scale (to within 1%) until the text fits the box, stopping at `minFontSize`.
- `fit: "grow"`: set `h` to the measured height.
- The measurements also feed the readable pass.

All measuring for one deck runs in a single batch of DOM writes followed by reads, so layout runs once per step instead of once per element.

## Part 4: The readable pass

The readable pass makes slides easy to read from the back of a room without anyone zooming. It runs automatically after every conversion and re-conversion, with nothing to confirm. It only writes to `slide.readable`, so the original layout is always one switch away.

The Studio opens on the readable layout. Editing an element there writes its readable values into the element itself and removes that element from `slide.readable`, so what the operator edits is what goes on screen.

### What counts as too small

Hark measures the size each text element actually renders at on a 1080p output, after autofit. Then:

| Role | Smallest size | In PowerPoint terms |
|---|---|---|
| title | 88 px | 44 pt |
| subtitle, body, table text, chart text | 64 px | 32 pt |
| caption | 48 px | 24 pt |
| footer, date, slideNumber, decor | not checked | |

The body size is a setting under Settings, Screens, "Smallest text", from 48 to 96 px, defaulting to 64. The other rows scale with it. A screen can have its own setting, because a stage display or a confidence monitor across the room needs a different size from the main screen.

### What the pass does

These steps are tried in order on each slide, and the pass stops at the first one that clears the slide:

1. Hide footer, date and slide-number elements on that slide (`hidden: true`). Hark still keeps them in the deck. Showing them again is a deck-level switch.
2. Cut text insets down to 7.2 px all round.
3. Grow text boxes into free space. Free space is the slide area not covered by any other visible element and more than 48 px from the slide edges. Boxes only grow in the direction their alignment allows: left-aligned text grows right, top-anchored text grows down, and centred text grows evenly.
4. Scale text up to the smallest size, keeping the ratio between sizes on the slide (a title stays bigger than its body), as long as it still fits in the space from step 3.
5. Split the slide. If body text still doesn't fit at the smallest size, the paragraphs that don't fit move to a new slide straight after this one. The new slide copies the background, the decor and the title with "(continued)" added. Paragraphs are never split mid-way, and a level-2 bullet stays with its level-1 parent. A split adds slides, so the report lists it, and turning readable off for that slide hides the continuation slides again.
6. Give tables, charts and previews room. Steps 1 to 5 can't fix their text. If it's still too small, the element moves to a new slide straight after this one, scaled up to fill the slide inside a 48 px margin, with the title copied above it. If even that isn't enough, a large table splits by rows across slides, repeating its header row on each.
7. Hark also adds a `focus` area around each table, chart and preview. Nothing depends on it, but an operator who wants a closer look can tap it on the Program monitor.

The pass never:

- changes colours, fonts or images, apart from the contrast fixes below;
- moves an element on top of another one;
- touches elements that are locked in the deck;
- shrinks anything.

### Contrast

Hark samples the rendered background under each text box. When text has a contrast ratio below 4.5:1 against it, Hark fixes it automatically, trying these in order until the text passes:

1. Add the "shadow" text effect.
2. If the text sits on a photo, darken the photo under it (or lighten it, for dark text), up to 40%. This is the same thing the Studio's "Darken photo" does.
3. Put a soft dark band (or a light one, for dark text) behind the text box at 60% opacity.

These changes are stored in `slide.readable` like the rest, so turning readable off undoes them. This is the only time the pass changes how something looks rather than where it sits.

### Where the operator sees it

- **The import report:** a line on the deck card, such as "12 slides made readable · 2 slides split · 3 need a look". There's nothing to confirm. Opening the line lists the slides, and each one opens in the Studio.
- **A Studio switch:** "Readable / Original", per slide and for the whole deck, with the before-and-after compare.
- **Focus areas:** when the Program monitor shows a slide that has them, they appear as small chips. Tapping one zooms the output to that area over 400 ms, and tapping it again goes back. Focus areas also take a key, F1 to F4, in the order they're listed.

## Re-conversion

Hark converts a deck again automatically when an imported `.pptx` has the same `sourceName` as a deck already in the library and shares at least half of its `sldId`s. Weekly decks like "Announcements.pptx" then update in place. A file that only shares the name becomes a new deck. The new conversion is merged slide by slide using `origin.sldId`:

- A slide whose `hash` hasn't changed keeps everything it has in Hark.
- A slide that changed in PowerPoint and was never edited in Hark is replaced by the new conversion, and the readable pass runs on it.
- A slide that changed in PowerPoint and was also edited in Hark takes the PowerPoint version. The Hark version stays in the deck's undo history, and the report lists the slide.
- New slides in PowerPoint come in at their PowerPoint position. Slides deleted in PowerPoint are removed, unless they were edited in Hark, in which case they stay and the report lists them.
- Continuation slides the readable pass added are rebuilt along with the slide they continue.

If the deck is on air while this happens, the live screen keeps showing the old slide until the operator moves to another slide. Hark never swaps out a slide on air.

## Import report

```ts
interface ImportReport {
  deckId: string
  source: string
  ms: { convert: number; media: number; measure: number; readable: number }
  bytes: { source: number; deck: number }
  slides: { index: number; status: "ok" | "readable" | "split" | "look"; issues: Issue[] }[]
  fonts: { family: string; result: "embedded" | "installed" | "substituted"; as?: string }[]
}
interface Issue {
  code: string // e.g. "wordart", "smartart-no-drawing", "font-missing", "contrast", "emf-partial"
  elementId?: string
  detail: string
}
```

The report is saved with the deck, so it can be opened again from the library card menu until someone closes it as reviewed.

## Performance targets

These are measured on the test corpus on a mid-range Windows laptop (4 cores, SSD) and checked in CI on Linux.

| What | Target |
|---|---|
| Converting a typical 40-slide deck, through step 6 | under 1.5 s |
| Full conversion, including measuring and the readable pass | under 3 s |
| `.harkpres` size compared with the source `.pptx` | 40% or less, typical |
| Opening the library with 500 decks | under 150 ms (reads `index.json` only) |
| Opening a deck from the library | under 100 ms to the first slide |
| Next slide on air, assets already preloaded | under one frame of work (16 ms) |
| Saving one edit | under 20 ms of main-thread time |

Every conversion records its timings in the report, so slow decks show up during testing.

## Testing

- **Unit tests in Rust** for each converter area, using small hand-written XML. This is how `presentations.rs` is already tested.
- **A corpus of about 30 real decks** kept outside the repo: announcements, sermon notes, lyrics, dense teaching slides, 4:3 decks, decks with charts, decks with SmartArt and decks with embedded fonts. Each deck gets a list of what to expect.
- **A fidelity harness.**
  - On a Windows PC with PowerPoint, PowerPoint renders each corpus slide to a PNG once. These pictures are used for testing only and never ship in a deck.
  - Hark renders the converted slide in headless Chrome at the same size.
  - The harness scores each slide on SSIM and on how far each text block's box is from its position in PowerPoint.
  - A change to the converter may not lower any slide's score by more than 0.01 without the change explaining why.
- **Round-trip tests:** v2 to v3, v3 export and import, and the old library move. Each must keep every field.
- **Limit tests:** zip bombs, `..` paths, huge images and malformed XML. Each must fail cleanly with a message, never crash.

## Rollout

Each phase is one PR.

1. **Format and storage.** Version 3 container, the deck folders, shared media, the library move, the version check and the migration on import, plus v2 import. Nothing about conversion changes yet.
2. **Converter fidelity.** Style references, preset and custom shapes, spacing and insets, autofit, tables, notes, hidden slides, sections and media. The fidelity harness lands here first.
3. **Converter breadth.** Charts, SmartArt, EMF and WMF to SVG, fonts, animations and transitions.
4. **Convert-only import.** The `.pptx` import calls only the converter. `pptx.rs` leaves the import path. Its COM export stays only as a tool for the fidelity harness on a Windows PC with PowerPoint. Decks in the library that were rendered by PowerPoint are converted once from the `source.pptx` Hark kept for them. After that works, the PNG renders and the `source.pptx` are both deleted. Hark keeps no `.pptx` files after this. "Edit in PowerPoint", the file watcher and the per-deck `pptx/` folders are removed. To bring in changes made in PowerPoint, import the file again (see [Re-conversion](#re-conversion)).
5. **The readable pass**, the report UI, focus areas, and the stage display showing notes.
