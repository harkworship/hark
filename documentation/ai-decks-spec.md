# New look and Hark Builder

Two features run by Claude Sonnet 5.5 behind the scenes:

- **Hark Builder** makes a good-looking deck from what the operator types.
- **New look** redesigns a deck already in Hark and keeps its words.

Both make a new deck. Neither changes the original or touches Preview or On screen.

The operator never sees the word Claude. On screen, in the island and in every message, the thing doing the work is the **Hark Builder**. Code, logs and this spec can name Claude and the model.

The Builder works from what the operator types, plus photos from Your photos and a notes file (Word, PDF, plain text or Markdown) if they pick any. New look works from the deck's own content and an optional line about how it should feel. A made deck goes on screen like any other, through Preview and Show.

## How it works

Claude returns a plan. Hark checks it and lays out the slides locally. The Builder uses a [series kit](series-kits-spec.md) that fits the words to its own frames. New look sends the deck's pieces with ids, gets ids back in layouts, and fills them with the original words, so there is nowhere for new wording to come from. A fitting step then makes sure every word is on a slide. The job waits for the new deck to save before reporting success.

## The key

The user's decision: the key is built into Hark, and the operator never sees or sets it.

- The crate's `build.rs` reads `HARK_CLAUDE_KEY` at build time, makes a random pad the length of the key, and writes `PAD` and `MASKED = key XOR PAD` to `OUT_DIR/key.rs`. The plain key is never in the source, the binary's strings or git.
- With no `HARK_CLAUDE_KEY` set, both arrays are empty and `has_key()` is false. Hark still builds and runs. The Builder bar still shows, and Build says this copy was built without the Hark Builder.
- Debug builds also read `HARK_CLAUDE_KEY` from the environment at run time, so a dev build doesn't need a rebuild to pick up a key.
- The key is unmasked into a local `String` only while a request is being built, and it's never logged, put in an error, sent to the webview or written to disk.
- `cargo:rerun-if-env-changed=HARK_CLAUDE_KEY` so a changed key rebuilds the crate.

This is obfuscation, not real protection. Anyone determined can pull a key out of a shipped app. The answer to that is a separate Hark key on its own workspace with a monthly spend limit, rotated if it leaks. It isn't more layers of encryption.

## Rust: `crates/claude` (`hark-claude`)

A thin client that only does what Hark needs. It follows the `crates/notes` pattern: build the body, post it, parse the reply, typed errors.

Dependencies: `reqwest` 0.12 with `json`, `serde`, `serde_json`, `log`, `tokio`, `thiserror`, `base64`, `zip` and `quick-xml` to read Word notes, and `image` 0.25 with `jpeg`, `png`, `webp`, `gif` and `bmp`, the picture types the media library takes. The `image` decoders are new to the tree. Measured on Linux in a release build without the key, the Rust side adds about 1.4 MB to the binary and the kit art, previews and fonts about 9.6 MB, 11 MB in all (64.1 MB to 75.1 MB).

### Request

```
POST https://api.anthropic.com/v1/messages
x-api-key: <key>
anthropic-version: 2026-10-21
content-type: application/json
```

```json
{
  "model": "claude-sonnet-5-5",
  "max_tokens": 32000,
  "stream": true,
  "system": [{ "type": "text", "text": "<system prompt from the webview>", "cache_control": { "type": "ephemeral" } }],
  "messages": [{ "role": "user", "content": [ <text and image blocks> ] }],
  "output_config": {
    "effort": "medium",
    "format": { "type": "json_schema", "schema": <schema from the webview> }
  }
}
```

- Model, URL and `max_tokens` are fixed in Rust. The webview sends the system prompt, the user text, the image refs, the schema and `effort` (`medium`, which keeps design and structure quality). Rust reuses one pooled HTTP client and sends the static system prompt with `cache_control: { type: "ephemeral" }`. The prompts and schema live in TS next to the builder that reads the reply, so the two change together.
- Don't send `temperature`, `top_p`, `top_k` or `thinking`. Sonnet 5.5 rejects `thinking: {type: "disabled"}`, and leaving it out gives adaptive thinking.
- Before the request, each photo picked from Your photos is copied into the deck picture store with `media_from_library`, which takes bare file names from the media library folder only, so the deck carries its own copy. A photo that can't be copied is left out with a warning.
- Pictures go as image blocks. Rust reads each `deck-media/…` ref from the app data folder, scales it to fit 384 px on the long side, encodes it as JPEG at quality 70, and sends `{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":…}}`. A 384×216 picture costs about 110 input tokens. At most 40 pictures go per request. Past that, the rest go as text only (their id and size), so a 120-photo deck doesn't cost 120 images.
- The text block labels each picture with its id just before the image, for example `Picture I3:`, so Claude can tie what it sees to an id.

### Streaming, progress and cancel

- Read the SSE stream: `message_start`, `content_block_delta` with `text_delta`, `message_delta` with `stop_reason` and `usage`, then `message_stop`. Concatenate the `text_delta`s.
- Count each `role` key for the Builder and each `layout` key for New look as the reply arrives. Send progress on the job’s Tauri channel at most every 250 ms, then send the final count if it changed.
- `claude_design(job_id, request, on_event: Channel<DesignEvent>)` returns the final JSON text. `claude_cancel(job_id)` drops the request through an abort handle kept in app state. One job runs at a time. A second start while one is running is refused with `Busy`.
- Timeouts: 10 s to connect, 60 s with no bytes from the stream, 240 s in all. A big request gets one more second for every 64 kB it sends, before the reply and in all, so a 10 MB PDF on a slow line isn't called offline while it uploads.

### Stop reasons and errors

| What happened                                          | Error                         | Island says                                                                      |
| ------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------- |
| No key built in                                        | `NoKey`                       | This copy of Hark was built without the Hark Builder.                            |
| No connection, DNS, timeout before the reply starts    | `Offline`                     | Check the internet connection and try again.                                     |
| Stream stalled or 240 s passed, 500, 529 and other 5xx | `TimedOut`, `Unavailable`     | Hark Cloud isn't answering right now. Try again in a minute.                     |
| 401 or 403, or a 400 with no PDF attached              | `Auth`, `BadRequest`          | Hark Cloud can't build right now. Try again later.                               |
| 429                                                    | `RateLimited { retry_after }` | Hark Cloud has reached its limit for now. Try again in about N minutes.          |
| `stop_reason: "refusal"`                               | `Refused`                     | Hark Builder wouldn't work on this. Try describing it another way.               |
| `stop_reason: "max_tokens"`                            | `TooLong`                     | That is too much for one go. Ask for fewer slides, or give it less to work from. |
| Reply isn't JSON or doesn't match the schema           | `BadReply`                    | The answer didn't make sense. Try again.                                         |
| The reply came back but Hark couldn't lay it out       | (none, found in TS)           | Hark couldn't lay out the slides. Try again.                                     |
| Notes file over its cap                                | `NotesTooBig { name }`        | `<name>` is too big to read. Use a smaller file, or paste the notes in instead.  |
| Notes file has no text                                 | `NotesEmpty { name }`         | `<name>` has no text in it. Check the file, or paste the notes in instead.       |
| Hark can’t open or decode the notes file               | `NotesUnreadable { name }`    | Hark can't read `<name>`. Save it as UTF-8 text or paste the notes in instead.   |
| The service sent back a 400 and a PDF was attached     | `NotesRejected { name }`      | Hark Cloud couldn't read `<name>`. Save it again, or paste the notes in instead. |
| (New look) Every slide is hidden or empty              | (none, found in TS)           | Every slide in this deck is hidden or empty, so there is nothing to redesign.    |
| Operator pressed Cancel                                | `Cancelled`                   | (nothing, the island just closes)                                                |
| The job crashed inside Hark                            | `Failed`                      | The Hark Builder stopped before it finished. Try again.                          |
| Another job is running                                 | `Busy`                        | Hark Builder is already working on a deck. Try again once it is done.            |

New look words two of these for a deck. Refused reads "Hark Builder wouldn't work on this deck. Try it with a different feel." Too long reads "This deck is too long for one go. Try a shorter one, or split it."

"Hark Cloud" is the paid service behind the Hark Builder, and the island names it only for trouble with the service or its limit. Errors cross to the webview as `{ kind, retryAfter?, name? }`. The webview owns the words, so they read like the rest of the island. Rust logs the status code and the `request-id` header at warn level, and never the key or the deck's content.

### Notes files

The operator can choose one file with Add notes or drop it on Presentations. Hark sends the notes online when the operator presses Build.

- For Word (`.docx`), Hark sends the body paragraphs as text. It leaves out headers, footers, comments and pictures.
- For plain text (`.txt`) and Markdown (`.md` or `.markdown`), Hark reads UTF-8 with or without a byte order mark. The text keeps its line breaks, indentation and Markdown syntax. Hark does not open links or load images from the file.
- For PDF (`.pdf`), Hark sends the document so the service can read its pages.

Word, plain text and Markdown allow up to 100,000 characters. A Word file can be up to 5 MB with up to 40 MB of unpacked `document.xml`. The PDF limit is 10 MB. Hark rejects oversized files and never cuts off the end of the notes.

- A 400 is blamed on the PDF only when a PDF was sent. Otherwise it reads as `Unavailable`.
- The file can come with a brief, or alone. With no brief, the request says to make the deck from the attached notes.
- The notes are what the room sees. The prompt asks for every heading, point, explanation, example and cited reference on the slides, one explained point per `point-sub` slide, and speaker notes for the speaker only. The speaker's own lettering or numbering stays at the start of the title ("A) We are commanded to go"). Unlabelled bullets under one heading, a conclusion included, each get a `point-sub` slide that repeats the heading, and the model never makes up a title for them. A heading that opens a group of labelled points always gets a slide. The cleaner turns a `point-sub` with nothing under its heading, or only the heading again, into a `point`. An explanation too long for every `point-sub` frame in the kit splits over two with the heading kept.

### Rust tests

- Body builder: fixed model and URL, no sampling params, no `thinking`, schema passed through, images become base64 blocks, the 40-picture cap.
- SSE parser fed recorded chunks: text joined across splits in the middle of a line, `stop_reason` picked up, progress counted, a `refusal` and a `max_tokens` stream.
- Status code to error kind.
- The masking from `build.rs`: unmask(MASKED, PAD) round-trips, and an empty key gives `has_key() == false`.
- Notes: a .docx's paragraphs and line breaks come out in order, a zip with no `document.xml`, a file over each cap, an empty document, a non-zip named .docx, an unknown extension, and the PDF block's shape.
- An ignored test, `live_design`, that makes one real call when `HARK_CLAUDE_KEY` is in the environment.

## TS: `src/engine/ai-deck/`

| File              | Does                                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompts.ts`      | The system prompt and the JSON schema                                                                                                                                              |
| `plan.ts`         | Plan types, and validating the reply into a clean plan                                                                                                                             |
| `build-kit.ts`    | Plan to a `Presentation` through the chosen series kit                                                                                                                             |
| `verse.ts`        | Fills verse slides from the local Bible                                                                                                                                            |
| `run.ts`          | Runs one job at a time: invoke, progress to the island and a small store, cancel, save the deck and record its id. It doesn't open the Studio or touch Preview. Loads on first use |
| `job-store.ts`    | The job's state, kept apart from `run.ts` so the Presentations grid can read it without loading the runner                                                                         |
| `extract.ts`      | Deck to a list of pieces with ids                                                                                                                                                  |
| `text-roles.ts`   | What each text box is (title, body, caption), for decks that don't say                                                                                                             |
| `look-plan.ts`    | New look plan types, and cleaning the reply so every piece is used once                                                                                                            |
| `look-prompts.ts` | The New look system prompt and JSON schema                                                                                                                                         |
| `layouts.ts`      | The twelve layouts as boxes on the 1920×1080 slide                                                                                                                                 |
| `new-look.ts`     | Plan, content and look to a `Presentation`                                                                                                                                         |
| `settle.ts`       | Gives a long title the height it needs, and lends a short title's spare height to the words under it                                                                               |
| `fit.ts`          | Splits what doesn't fit onto following slides                                                                                                                                      |
| `table-rows.ts`   | Table row heights, and splitting a long table by rows                                                                                                                              |
| `measure.ts`      | The measuring the fit needs. `components/presentation/measure-text.ts` does it in the page                                                                                         |
| `look-fonts.ts`   | Loads the look's fonts before anything is measured                                                                                                                                 |
| `new-look-ui.ts`  | Which deck the New look panel is open for, and where focus goes when it closes                                                                                                     |

### Content and ids (New look)

`extract(deck)` walks every slide that isn't hidden, in order, skips decoration (`role: "decor"`, master elements, empty text, lines, plain shapes with no text), and lists:

- `P1, P2, …` text paragraphs, with the slide number and the role of the box it came from (title, subtitle, body, caption…). The runs are kept with bold, italic, underline, links and line breaks. Colour, size and font are dropped, because the look sets those.
- `I1, …` pictures and videos (media ref, size, whether it filled the slide). Icons (under 160 px on the long side), slivers (under 32 px on the short side) and a picture fully hidden under another one are left out. A PNG on top doesn't hide what's under it, since it might be a see-through frame over a photo.
- `T1, …` tables, `C1, …` charts, kept whole.
- `N1, …` speaker notes, one per source slide.
- Slide numbers, dates and footers are dropped. The builder doesn't add them back.

Claude gets the text of each paragraph with its id, grouped by source slide, so it can see how the original was arranged. It gets each table as rows of text and each chart as its title and series names.

Hidden slides are left out of the redesign and copied as they were to the end of the new deck, still hidden, so nothing goes missing.

### The look

```json
{
  "look": {
    "background": "#0E1A2B",
    "surface": "#16263D",
    "text": "#F4F1EA",
    "muted": "#A9B4C2",
    "accent": "#E8B04B",
    "heading_font": "Source Serif",
    "body_font": "Inter",
    "backdrop": "gradient"
  },
  "slides": [ ... ]
}
```

- `heading_font` and `body_font` are enums of fonts Hark ships, so every output shows them with no download: `Inter`, `Source Serif`, `Geist`, `Barlow Condensed`, `Carlito`, `Caladea`, `Arimo`, `Tinos`. `new-look.ts` maps them to the CSS names (`Inter Variable`, `Source Serif 4 Variable`, `Geist Variable`, …).
- `backdrop` is `solid`, `gradient` (background to surface, top left to bottom right) or `photo` (title and section slides use their picture full bleed with a dark overlay).
- The colours are checked in code, because the schema can't. A bad hex falls back to the default look. `text` against `background`, and against `surface`, must reach 4.5:1. If it doesn't, `text` becomes near white or near black, whichever is further. `muted` is held to 3:1 and only used for captions and references. These are the colours on the slides, which the room sees. Hark's own interface colours, red included, don't apply to them.

### Layouts

Each layout is a set of boxes in the 1920×1080 design space with roles. Sizes start at or above the floor (title 88, body 64).

| Layout          | Slots                      | Shape                                                                           |
| --------------- | -------------------------- | ------------------------------------------------------------------------------- |
| `title`         | title, body (subtitle)     | Centred stack, accent rule under the title                                      |
| `section`       | title                      | Big title left-aligned at mid height, accent bar on the left                    |
| `statement`     | body                       | One short line, centred, heading font, large                                    |
| `bullets`       | title, body                | Title at top, body below, left-aligned                                          |
| `two-columns`   | title, body, second        | Title at top, two equal columns                                                 |
| `picture-left`  | picture, title, body       | Picture fills the left half, text on the right                                  |
| `picture-right` | picture, title, body       | Mirror of picture-left                                                          |
| `full-picture`  | picture, body (caption)    | Picture full bleed, caption on a dark band at the bottom when there's a caption |
| `quote`         | body, second (who said it) | Large quote in the heading font, attribution in muted                           |
| `verse`         | body, second (reference)   | Verse text centred, reference in accent below                                   |
| `table`         | title, table               | Title at top, table fills the rest                                              |
| `chart`         | title, chart               | Title at top, chart fills the rest                                              |

Pictures use `fit: "cover"` with the focus point kept from the original if it had one. Tables and charts are restyled to the look's colours and fonts but keep their data.

### New look schema

Each slot is a list of content ids:

```json
{
  "layout": "picture-left",
  "title": ["P4"],
  "body": ["P5", "P6", "P7"],
  "second": [],
  "picture": ["I2"],
  "table": [],
  "chart": [],
  "notes": ["N2"]
}
```

What the prompt asks of Claude:

- Use every id exactly once. Notes go on the slide whose content they talk about.
- Keep the order of the talk. Merging two thin slides or splitting a crowded one is fine.
- Never write words. Slots hold ids only, so there's nowhere to put new text.
- Pick layouts that suit the content, and only use a picture layout when there's a picture for it.
- Pick a look that suits the deck's subject and a church projector: strong contrast, no busy textures.
- An optional line from the operator ("warm, for Easter") is passed as a style hint.

### Content check (New look)

`look-plan.ts` cleans the reply before building:

- Unknown ids are dropped. An id used twice keeps its first use.
- An id in the wrong kind of slot moves to the right one: a picture in `body` goes to `picture`, a paragraph in `picture` goes to `body`.
- A slide that ends up empty is dropped. A picture layout with no picture becomes `bullets`. A `table` or `chart` layout with nothing in it does the same.
- `title` and `section` take a picture. Under a `photo` backdrop it fills the slide behind a dark overlay. Otherwise it sits on the right half, beside the words.
- When the model splits a slide, the next part may repeat the title id of the part before. That repeat is kept as `again`, shown as the title, and not counted as a placement.
- A piece the model left out goes back next to the piece before it from the same source slide (or after, if it came first). Where that slide's layout has no room for another line, or the piece is a picture, table or chart, it gets a slide of its own straight after. Only a piece with no placed neighbour at all goes on a slide at the end. The island says how many there were.
- Notes not placed are attached to the slide holding the first paragraph from the same source slide.

After this, every paragraph, picture, table and chart in the original appears exactly once in the new deck. That's tested with a property check over five made-up test decks and generated plans.

### Hark Builder schema

Builder returns `{ kit, series, slides: [{ role, … }] }`. Each role has its own fields, described in [The Builder](series-kits-spec.md#the-builder). The series names the deck. A style chosen by the operator fixes the kit. Auto lets Claude choose one for the whole deck. Hark remembers the kits of the last three Builder decks on this computer and asks Auto for a different one, so a church that builds every Sunday doesn't get the same kit each week.

- A picture slide can only use a photo the operator picked.
- Scripture slides carry references such as `John 3:16-18`. Hark reads the chapter from the current Bible and keeps every available verse in the requested range. If part is missing, the island reports how many verses Hark found. If none are available, the slide shows the reference and the island warns the operator. There is no cap on a range, so a model that asks for all of Psalm 119 gets about 176 slides.
- Slides sets the target for the plan. Auto allows up to 60 planned slides, so a full sermon fits. Passages and long text can take more slides in the finished deck.
- Hark rejects a plan that produces no slides.

### Building a New look deck

1. Make the master from the look: background, text defaults (body font, text colour), shape defaults (accent).
2. For each planned slide, take the layout's boxes, put the slot content in them (paragraph runs restyled with the look's fonts and colours, bold and italic kept), and add the layout's decor shapes in the accent. A table is scaled to fill its box, and its text grows with its rows (up to 3×), so it doesn't keep small text in tall cells.
3. Add " (new look)" to the original title.
4. Set `origin: { kind: "claude", from?: originalId, model: "claude-sonnet-5-5", at }`, and keep the original's `fonts` and media refs so nothing gets copied.
5. Load the look's fonts, so the measuring is right.
6. `settle` each slide. A title longer than its box takes more height, upward first when it's bottom-aligned, then down, moving what's under it. A short bottom-aligned title lends the height it doesn't use to the box of words under it.
7. `fit` what still runs over. Titles start at 88 px and body text at 64. Body text never shrinks to make more fit: the rest goes on a slide straight after, under the same title. A long table splits by rows and repeats its header. Only a single word too long for its box takes the size below that.
8. Save the deck. It doesn't open by itself.

Every source piece is copied by reference (same media ref, same runs), so a 25-slide redesign makes no new media files.

## The operator's side

The designs were approved in Figma (file 5hM5XkdqSH3rQ6102zkF7C, Studio rows from y8700). This is what they show.

**The Builder bar.** The first presentation view and the bar above the grid share a draft. Type a brief, paste a sermon or attach a notes file. Add photos if needed. Style shows a grid of 12 previews. Use the arrow keys to move between styles and Enter to choose one. Slides sets a target count. Both default to Auto. Build sends the request online. Cancelling or a failed job keeps the draft. Saving clears it only if the operator hasn’t edited it since starting the job.

**Next to the bar.** Start blank and Import a deck stay one press away, so the bar doesn't become the only way to make a deck.

**The building card.** While a job runs, a card for it sits first in the grid. It shows the title, the stage line and Cancel until saving begins. When the job is done the card becomes the new deck.

**New look.** It is in a deck's right-click menu, in the bar under the presentations once a deck is picked, and in the Studio's top bar for the open deck, where the latest edits are saved first. Its one optional field is "How should it feel?", with a line saying the original won't change. A deck shown as PowerPoint's own pictures doesn't offer it, since there are no words to lay out.

**The island.** All states use the same notice, and the stage lines run in this order, showing only the ones that apply: "Reading your notes", "Planning the slides", "Adding the verses", "Laying out slides", "Saving the presentation". There are no time estimates.

- Working: "Hark Builder is making Easter Sunday" ("redesigning" for New look), the stage line, a progress bar once the size is known, and Cancel. The bar never moves on its own, since a looping animation redraws the whole window on WebKitGTK. Glacier, because it's an action under way and nothing is on air. While the plan is coming in, the line adds the count, "Planning the slides, 7 of 25", or "7 so far" when the count is Auto.
- Done: the deck's name and "Show in Presentations". New look adds "The original is unchanged." It doesn't open the Studio or touch Preview.
- Failed: "Hark Builder couldn't make Easter Sunday", the reason from the table above, and Try again. A neutral outline with an amber icon. Never red, because nothing is on air, and never Glacier, because nothing is under way.
- If saving fails, the deck stays in memory. Retry save writes it to disk without another cloud request. Closing Hark before it saves can lose the deck.
- No key: the bar still shows, and Build gives the no-key message. Hiding them would make support harder ("where's the button?").

**Hark Cloud.** Offline reads "Check the internet connection and try again." Trouble with the service reads "Hark Cloud isn't answering right now. Try again in a minute." The limit reads "Hark Cloud has reached its limit for now. Try again in about N minutes." The bar stays, so the operator can try again when it clears.

Offline shows in the bar before Build, through `src/engine/ai-deck/cloud.ts`, in place of the field. The limit only shows once a job hits it. The Hark Cloud panel (Figma 1027:51146) waits for Hark Cloud accounts and is not built here.

One job runs at a time. A second start is refused with "Hark Builder is already working on a deck", and the running job carries on.

None of it touches Preview, On screen or Blank. Running a job during a service is allowed. The work happens in Rust's async runtime and the webview just waits on a channel.

## Cost

Sonnet 5.5 is $2 per million input tokens and $10 per million output.

Short briefs (b1 to b3, one live run each) took about 1.5k input and 1k output tokens, under $0.02 and 4 to 5 s. A full sermon from a notes file costs mostly in output, since the plan carries every point and verse reference, so the island's progress line matters there.

New look was measured on five decks, one live run each, before it moved to its own fitting step. The request and the plan are the same.

| Source slides | Input tokens | Output tokens | Cost  | Time    |
| ------------- | ------------ | ------------- | ----- | ------- |
| 7             | 3,262        | 655           | $0.01 | 4.4 s   |
| 10            | 5,574        | 1,174         | $0.02 | 17.3 s  |
| 29            | 8,493        | 1,729         | $0.03 | 19.4 s  |
| 34            | 15,562       | 4,444         | $0.08 | 20.8 s  |
| 78            | 39,412       | 20,041        | $0.28 | 128.7 s |

A dense deck can grow to about three times its slides once every line is big enough to read from the back row.

On the operator's machine: no new frontend dependency. The Rust crate adds the `image` decoders (see the crate section above for the measured size). While a job runs, each photo is decoded at full size in turn, off the interface thread, and kept as a thumbnail of about 15 kB. The bar takes at most 12 photos, under the crate's cap of 40. The reply text is the only other memory. Nothing runs when no job is running. Laying out the slides gives the main thread back about every 12 ms, so a Show pressed during a build doesn't wait for it. In Chrome at 4x CPU throttle, a 43-slide notes deck takes about 1.5 s from reply to saved, and the longest task while laying out went from about 1 s to under 0.1 s.

## Tests

- `plan.test.ts`: the cleaner drops unknown roles, turns an empty `point-sub` into a `point`, keeps to the slide limit and the chosen kit.
- `build-kit.test.ts`: every kit builds within 1920×1080, picture slides use only the operator's photos, the deck records its origin.
- `verse.test.ts`: chapter lookup covers a complete range, missing verses and a failed Bible read.
- A property test: random valid and invalid replies always give a deck that fits the slide and keeps to the slide limit.
- `extract.test.ts`: ids in order, decoration and icons skipped, hidden slides kept aside, bold and italic kept, colour and size dropped.
- `look-plan.test.ts`: unknown ids, duplicates, wrong slots, empty slides, and left-out pieces going back beside their neighbours.
- `new-look.test.ts`: every layout builds within 1920×1080, bad text colours are fixed, the original deck is unchanged.
- `settle.test.ts` and `fit.test.ts`: long titles, words that run over, and long tables.
- `new-look-property.test.ts`: any plan, valid or not, gives a deck that holds every source piece exactly once.
- `run.test.ts`: progress reaches the store and the island, Cancel calls `claude_cancel` and leaves no deck, each error kind gives its message, a second start while running is refused, and the notes stage shows only when there are notes.
- `island.test.ts` and `island.test.tsx`: a busy notice updated in place keeps its place and isn't read out again when quiet, and the bar and the amber-icon error render.
- Live: with the intelliq key in `HARK_CLAUDE_KEY`, run the Hark Builder on briefs and sermon notes. Render the decks with the SlideView harness into contact sheets and check them by eye: readable, on brand, nothing missing.
