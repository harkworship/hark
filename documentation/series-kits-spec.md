# Series kits

A series kit pairs artwork with type and leaves clear space for the words. In Builder, choose a style for the whole deck or leave Style on Auto. Hark uses the kit’s frames for titles, points, scripture, lyrics, announcements and closing slides.

| Style              | Design                                           |
| ------------------ | ------------------------------------------------ |
| Linocut            | Hand-cut prints in vermilion and black           |
| Collage            | Cobalt and orange cut paper                      |
| Luminist           | Painted landscapes in warm light                 |
| Engraving          | Black ink on cream                               |
| Modern Minimal     | Teal arches on warm white                        |
| Cinematic          | Widescreen mountain scenes and condensed titles  |
| Dark Luxury        | Gold linework on deep emerald                    |
| Editorial          | Tall serif headlines and rust duotone landscapes |
| Abstract Gradient  | Cyan and lilac ribbons on indigo                 |
| Nature Photography | Woodland, lake and mountain photographs          |
| Modern Worship     | Centred capitals and violet stage lighting       |
| Kids Ministry      | A smiling sun, rainbow and bold blue letters     |

This page describes what is in the code. The kit data is in `src/lib/kits/`, the Builder side is in `src/engine/ai-deck/`. Kit applied by hand in the Slide Studio is not built (see "By hand").

## What ships

- **Art.** 47 WebP files in `public/kits/<kit>/<name>.webp`, about 8.9 MB in all (1920×1080, and 608×1080 for `side`). The picker loads 240×135 previews from `public/kit-previews/`. `public/` keeps the URL stable at `/kits/<kit>/<name>.webp` in dev, in the built app and in every window.
- **Fonts.** Abril Fatface, Archivo Black, Instrument Serif, Cormorant Garamond and Libre Caslon Text, Latin subset, in `public/fonts`, declared in `src/index.css`, with their OFL texts. Barlow Condensed, Inter and Source Serif 4 were already bundled. `src/lib/kit-fonts.ts` lists every face and `loadKitFonts()` loads them all, bundled ones too, so text measuring never runs on a fallback font. Source Serif 4 is imported with its optical size axis (`opsz.css`), since the designer's line breaks only match with it.
- **Art refs.** A deck names a kit picture as `kit:<kit>/<name>`, for example `kit:linocut/hero`. `src/lib/kit-art.ts` holds the list of files per kit, `isKitArtRef` and `kitArtUrl`. `mediaUrl()` resolves the ref, so every place that draws a `MediaRef` draws kit art.
- **Kit data.** `linocut.ts`, `collage.ts`, `luminist.ts`, `engraving.ts` and `samples.ts`, generated from the designer's dump by `scripts/kits-convert.ts`. Do not edit them by hand. Run `node scripts/kits-convert.ts` and then `npx prettier --write src/lib/kits/*.ts`. The dump left room for words over the art in a few frames, so long text could run into Linocut's birds and sun or Collage's torn paper. `art-fixes.ts` corrects those frames, measured against the art, and `index.ts` applies it when it builds `KITS`.
- **Additional kits.** `collection.ts` defines the eight newer styles. Each has three backgrounds with its own text widths and 13 frames, including alternate point and scripture layouts. The previews show the title “Grace and Truth” rendered with Hark’s slide renderer.
- **Kit code.** `render.ts` fits and places a frame, `fit.ts` holds floors and break ranking, `meter.ts` measures and wraps, `lockup.ts` builds the series title, `deck.ts` turns roles and words into slides and decks.
- **Builder.** `src/engine/ai-deck/build-kit.ts` builds a deck from a plan, `plan.ts`, `prompts.ts`, `run.ts` and `verse.ts` carry the request, the cleaning and the Bible fill.

### Photography

The following photographs are adapted under the [Unsplash License](https://unsplash.com/license). Hark ships the cropped, colour-graded backgrounds locally.

- **Cinematic** uses [the ridge](https://images.unsplash.com/photo-1469474968028-56623f02e42e), [the valley](https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05) and [the night sky](https://images.unsplash.com/photo-1519681393784-d120267933ba).
- **Editorial** uses [mountain layers](https://images.unsplash.com/photo-1500534314209-a25ddb2bd429).
- **Nature Photography** uses [the forest](https://images.unsplash.com/photo-1441974231531-c6227db76b6e), [the lake](https://images.unsplash.com/photo-1470770841072-f978cf4d019e) and [the mountains](https://images.unsplash.com/photo-1464822759023-fed622ff2c3b).
- **Modern Worship** uses [stage lighting](https://images.unsplash.com/photo-1506157786151-b8491531f063) and [the night sky](https://images.unsplash.com/photo-1519681393784-d120267933ba).

### Why a ref

The art is about 9 MB. Packing it into each deck would bloat every `.harkpres`, and copying it into the media folder would need a first-use step and could fail offline. A ref is about 20 bytes, needs no copy, and works from first launch on every machine that has Hark.

| Path                                                      | How it works                                                                                                                                                            |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slide background, image element, image fill, bullet image | They call `mediaUrl()`, which returns `/kits/<kit>/<name>.webp`.                                                                                                        |
| Thumbnails, output windows, Program view                  | They render the same `SlideView`, and every window serves the same `public/` files.                                                                                     |
| NDI                                                       | NDI streams the verse canvas only today. Slides are DOM and are not sent.                                                                                               |
| Media library                                             | Kit art is not a library item. The Studio's picture picker returns a ref through `pictureRef()`, which passes kit refs through untouched.                               |
| Save, sweep and `.harkpres` export                        | The packer, `named_refs` and the sweep only follow `deck-media/<hash>` refs. A kit ref is ignored, so nothing is packed or deleted, and `finds_refs_in_json` pins that. |
| `.harkpres` opened on another machine                     | The ref resolves from that machine's own copy.                                                                                                                          |

A deck made with a kit shows no picture in a Hark that does not carry that kit, the way any missing media behaves. Adding a kit or a picture to an existing kit is safe. Renaming or removing one is a format break, so a file keeps its name for good.

## The kit shape

All coordinates are in the 1920x1080 design space and sizes are px at that size. The full types are in `src/lib/kits/types.ts`. The parts that matter:

```ts
interface Kit {
  id: KitId // "linocut" | "collage" | "luminist" | "engraving"
  name: string
  mood: string // shown to the model, so it can choose by mood
  suits: string // which series it suits
  art: Record<string, { ref: string; calm: Box | null }>
  colours: { name: string; hex: string; use: string }[]
  fonts: Record<string, FontRole> // lockup, line and so on, with the size range the designs use
  shadow: Shadow | null // Collage only: the lockup's drop shadow
  bug: Layer[] // the corner bug, as drawn on notes-bg
  frames: Frame[]
}

interface Frame {
  id: string // the role, plus ".2" and so on for a sample variant
  role: FrameRole // 16 roles, see below
  samples?: number[] // places in the designer's sample row that use it
  background:
    | { kind: "art"; art: string; flipX?: boolean; fallback: string }
    | { kind: "solid"; colour: string }
    | { kind: "none" } // lower and side thirds over a camera feed
  layers: (ImageLayer | ShapeLayer | TextLayer)[] // bottom to top
  calm: Box | null // the art's calm area, flipped with it
}

interface TextLayer {
  type: "text"
  slot: SlotName | null // null for fixed words, like the corner bug
  text: string // the designer's sample words
  box: Box
  style: TextStyle // family, weight, italic, size, colour, letterSpacing, lineHeight, align, upper
  shadow?: Shadow
  runs?: StyleRun[] // the sample's mixed styles
  key?: KeyStyle // what a *key word* changes, taken from those runs
  tight?: boolean // the box was as wide as one line, so it may widen
}
```

Roles: `title`, `title-2`, `notes-bg`, `blank-bg`, `point`, `point-sub`, `scripture`, `scripture-long`, `statement`, `lyrics`, `announcement`, `closing`, and the four thirds (`lower-third-scripture`, `lower-third-lyric`, `side-third-scripture`, `side-third-lyric`). The thirds are for a camera feed and the Builder never offers them.

Slots: `lockup`, `sub`, `reference`, `label`, `kicker`, `title`, `heading`, `line`, `verse`, `lyric`, `what`, `when`, `where`. `lockup` layers are the series title and are drawn by the lockup builder. A kit may have several frames per role, since the designer's sample service reuses a role with other art. Frame counts: Linocut 29, Collage 29, Luminist 24, Engraving 25.

`sampleService(kit)` uses the original designer samples where available and a shared 14-slide service for the eight additional kits. A key word is marked `*word*`. Layers that share a slot, like three lines on `point-sub`, are one slot in the sample with one line each, joined by a newline, and the renderer treats them as one text.

A frame maps onto the existing slide model with no new element types. An image layer is an `ImageElement` with `src`, `crop` and `flipX`, a shape is a `ShapeElement`, text is a `TextElement`. A frame's background is a `SlideBackground` of type `image` (the `kit:` ref) or `solid`. `SlideBackground` has no flip flag, so a flipped frame draws the art as a full-slide `ImageElement` with `flipX` at the bottom of the stack. The slide saves as plain slide JSON.

## Fitting

`renderFrame(kit, frame, words, options)` makes one slide. `renderAll` makes as many as the words need. Both take an optional `meter` so tests and the browser measure differently.

1. **Words in.** `contentFor(frame, words)` puts the slide's words in the frame's own slots. A title goes to `lockup`, else `title`, `heading` or `what`. `sub` goes to `sub`, else `line`.
2. **Space.** The text may use the art's calm area, or the spread the design itself used, whichever is larger. A frame never gets less room than its own sample had, even where a big line box reaches past the 48 px margin.
3. **Flow.** Texts in the same vertical band share a row. Rows keep the design's gaps (up to 48 px), centred if the design was centred, else fixed at the nearer edge.
4. **Shrink.** If the stack does not fit, the tallest text shrinks in 4 px steps down to its floor. Floors: lockup 120, verse and lyric 64, line, when and where 64, title, heading and what 80, sub, kicker, reference and label 36. A design that starts under its floor keeps its own size.
5. **Split.** If it still does not fit at the floors, the longest splittable slot (verse, lyric, line, title, heading, what, when, where, sub) is cut near `1/n` of its words, with `n` growing from 2 until the first part fits. The first part is this slide, the rest becomes the next slide with the same frame. Slots that are not splittable (reference, kicker, lockup) repeat on every part.
6. **Break ranking.** A cut goes at the best break near the target: line break, sentence end, semicolon, colon, comma, then the nearest word. Key marks survive the cut.

Wide boxes. A box that was only as wide as one line of the sample (`tight`) may grow to the margin, so a longer line is not forced to wrap.

## The lockup

The series title is set big, with small joining words between: "Jesus / the / Creator". `lockup.ts` reads each title frame's drawing for its rhythm and sets any title the same way.

- **Words.** Connectors are `the of and in a for to our my his with from`. A connector that has a word on each side is set small between the lines. A title of one word is one big line. A word that is not a connector is a big word.
- **Arrangements.** The builder tries the ways to break the big words into lines, all on one line, each on its own, and prefixes, and keeps the one whose smallest line is biggest. It sizes the big lines to fill the width of the design's lockup box and its height.
- **Floor.** The aim is 120 px. A frame that cannot hold the title at 120 is a poor home, so `chooseTitleFrame` picks another title frame of the same kit (`title-2` to `title`) with the biggest smallest line.
- **Drop.** Under 100 px the connectors leave the lockup and become ordinary words of the title, set in normal flow. The plain version is used when it comes out bigger.
- **Side blocks.** The sub line and reference sit beside the lockup where the design had them. A side block placed against a connector (Luminist, Collage `title-2`) keeps the design's position, not a position derived from the connector. This is not rebuilt for each title.

## Choosing a kit and a role

### The Builder

The model returns the kit once for the deck, the series title and the slides. A slide is a role and its words:

```
{ kit, series, slides: [{ role, title, sub, kicker, lyric, reference, what, when, where, picture, notes }] }
```

Roles the model may use: `title`, `point`, `point-sub`, `scripture`, `statement`, `lyrics`, `announcement`, `closing`, `blank` and `picture`. `blank` maps to `blank-bg`. The Style menu shows a preview of each kit. Choosing one limits the schema to that kit. Auto lets the model pick.

The flow in `run.ts`: `builderRequest` builds the system prompt and the schema, the model answers, `cleanBuilderPlan` repairs the reply, `fillVerses` looks each scripture reference up in the open Bible, `loadKitFonts` loads the faces, `buildFromBrief` builds the deck. The model never writes a Bible verse. A scripture slide takes a reference, and each verse of a range becomes one slide with its own reference. A single verse over 40 words is cut at its best break into parts that keep the reference. Words that overflow the frame whose turn it is try the kit's other frames for the same role before they are cut. A verse also tries `scripture-long`. So a verse or an explanation is cut only when no frame in the kit holds it whole. A heading that would shrink below 80% of its design size tries the role's other frames too, and keeps the one where it stays biggest, so one point doesn't look smaller than the next. Hark reads a range from the cached chapter. The island warns when only some verses are available or a Bible read fails. With no verses available the slide keeps the reference alone.

`buildFromBrief` for each slide:

- Picks the frame. A `Rotation` never uses the same frame twice in a row while another exists, never shows the same background more than three times in a row where the role allows it, and brings in a frame with the side panel about every fourth slide. A long verse (over 150 characters) starts in a `scripture-long` frame.
- A role the kit lacks falls back: `title-2` to `title`, `statement` and `point-sub` to `point`, `scripture-long` to `scripture`, `announcement` to `point-sub`, `closing` to `title`, `lyrics` to `scripture`.
- A title slide chooses its title frame with `chooseTitleFrame`.
- A `picture` slide is a full-bleed picture with a paper band along the bottom (caption in the kit's line font, floor 48) and the kit's corner bug on a small paper tab, with the series name. If the caption needs more than two lines at the minimum size, the full caption goes in the speaker notes. Without a matching picture it falls back to a point slide.
- Speaker notes go on the first slide a plan slide makes.
- The deck's master is the kit's paper colour with the kit's line font as the default. The kit does all the fitting, so nothing restyles the slides after it.

`newKitDeck(kit, title)` makes a deck with its title slide, for the editor to add to.

### By hand

Not built. The Slide Studio would get two actions: apply a kit to a deck (every slide takes the frame for its role, words carried across), and set the frame of one slide. Both would write the same background, layers and text boxes as the Builder, with `origin.kit` recording the kit and role.

## The dump and the converter

The designer dumps every frame to `/tmp/ai-decks-figma/themes/r3/kits/spec/<kit>.json` and kit-level values to `<kit>-kit.json`. `scripts/kits-convert.ts` reads them and writes `src/lib/kits/<kit>.ts` and `samples.ts`.

What it does:

1. **Art.** `linocut/hero.png` becomes `kit:linocut/hero`. A name not in `KIT_ART` stops the run.
2. **Slots.** The layer name `slot:<content>` marks a slot. Unnamed text is a fixed layer. Words in all capitals mark `upper`.
3. **Key style.** A text node with mixed runs gives the layer's `key` style, and the sample's marked key words.
4. **Variants.** Frames that repeat a role (from the sample service) are kept with ids like `point-sub.2`. Two frames count as the same when they differ only in the words and the sizes they ended at, and are merged.
5. **Flip.** A flipped background becomes `flipX` on the background, and the renderer decides how to draw it.
6. **Samples.** The sample row becomes `SAMPLE_SERVICES`, and the tests rebuild each sample slide from its frame.

Moments. `<kit>-moments.json` is a second dump the designer made for kits with more roles (a name, a list, a word, a payment, dates). The converter does not take it unchanged. It would need: nine new roles, five new slots (`name`, `list`, `word`, `payment`, `dates`), repeated slots (a list of several entries), a photo placeholder as an image layer with a null file and an arch frame, and renderer support for all of it. This is not built.

## Checks that exist

- Kit data: art refs match the shipped files, frame ids are unique with a plain frame per role, every text size is 40 or more, every text box sits inside the slide, each sample service has 14 or 15 slides on frames that exist.
- Each sample slide rebuilds from its frame and matches the dump's words and sizes.
- Rotation, role fallback, picture slides, notes and ids, in `deck.test.ts`.
- The lockup: connectors, floors, drop to plain flow, every word kept, `chooseTitleFrame`.
- The Builder end to end: request, cleaning, Bible fill, build, with a property test over random plans.
- Text measuring in most tests uses an estimate. `src/test/font-meter.ts` measures with the kits' own font files instead (advance widths, variable axes included, no kerning), and comes out a percent or two wider than Chrome's canvas, never narrower. `deck.test.ts` uses it to check that every kit holds each verse and explanation from two real sermons on one slide. Row renders in a real browser are still the check for exact wraps.

## Known differences from the designs

- Wraps can differ by a word in a few places, since the estimate meter and WebKitGTK optical sizing are not the designer's renderer.
- Title lockups come out a few percent smaller than the drawing in Collage and Engraving, since the real fitting leaves room for the sub and reference.
- A Collage lockup with a wide second word ("Creator") can reach into the art's edge.

## Open questions

- The coordinator asked to leave the Linocut `blank` art unused for now. Keep it for a later use or drop it.
- Side blocks beside a connector are not rebuilt per title. Is the designer's fixed position good enough for every title?
- Should Apply kit also set the deck's theme colours, so text the operator adds later matches? That needs a `PresentationTheme` per kit.
- Moments need the work listed above. Is it wanted?
- Does WebKitGTK apply the optical size axis the way Chrome does? The row renders were checked in Chrome.
