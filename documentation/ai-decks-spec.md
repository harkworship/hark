# Hark Builder

The Hark Builder makes a good-looking deck from what the operator types, run by Claude Sonnet 5.5 behind the scenes.

The operator never sees the word Claude. On screen, in the island and in every message, the thing doing the work is the **Hark Builder**. Code, logs and this spec can name Claude and the model.

It builds a new deck from what the operator types, plus photos from Your photos and a notes file (Word, PDF, plain text or Markdown) if they pick any. It never changes another deck and never touches Preview or On screen. A made deck goes on screen like any other, through Preview and Show.

**New look**, which redesigns a deck already in Hark, is not built yet. It needs the readable pass from the PowerPoint converter, so it comes after that lands.

## How it works

Claude returns a plan. Hark checks it and lays out the slides locally with a [series kit](series-kits-spec.md) that fits the words to its own frames. The job waits for the new deck to save before reporting success.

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

Dependencies: `reqwest` 0.12 with `json` and `stream` (crates/stt already enables `stream`), `serde`, `serde_json`, `tokio`, `thiserror`, `base64`, and `image` 0.25 with `jpeg`, `png`, `webp`, `gif` and `bmp`, the picture types the media library takes. The `image` decoders are new to the tree. Measured on Linux in a release build without the key, the Rust side adds about 1.4 MB to the binary and the kit art, previews and fonts about 9.6 MB, 11 MB in all (64.1 MB to 75.1 MB).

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
- Count each `role` key as the reply arrives. Send progress on the job’s Tauri channel at most every 250 ms, then send the final count if it changed.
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
| Operator pressed Cancel                                | `Cancelled`                   | (nothing, the island just closes)                                                |
| The job crashed inside Hark                            | `Failed`                      | The Hark Builder stopped before it finished. Try again.                          |
| Another job is running                                 | `Busy`                        | Hark Builder is already working on a deck. Try again once it is done.            |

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

| File           | Does                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompts.ts`   | The system prompt and the JSON schema                                                                                                                                              |
| `plan.ts`      | Plan types, and validating the reply into a clean plan                                                                                                                             |
| `build-kit.ts` | Plan to a `Presentation` through the chosen series kit                                                                                                                             |
| `verse.ts`     | Fills verse slides from the local Bible                                                                                                                                            |
| `run.ts`       | Runs one job at a time: invoke, progress to the island and a small store, cancel, save the deck and record its id. It doesn't open the Studio or touch Preview. Loads on first use |
| `job-store.ts` | The job's state, kept apart from `run.ts` so the Presentations grid can read it without loading the runner                                                                         |

### Hark Builder schema

Builder returns `{ kit, series, slides: [{ role, … }] }`. Each role has its own fields, described in [The Builder](series-kits-spec.md#the-builder). The series names the deck. A style chosen by the operator fixes the kit. Auto lets Claude choose one for the whole deck. Hark remembers the kits of the last three Builder decks on this computer and asks Auto for a different one, so a church that builds every Sunday doesn't get the same kit each week.

- A picture slide can only use a photo the operator picked.
- Scripture slides carry references such as `John 3:16-18`. Hark reads the chapter from the current Bible and keeps every available verse in the requested range. If part is missing, the island reports how many verses Hark found. If none are available, the slide shows the reference and the island warns the operator. There is no cap on a range, so a model that asks for all of Psalm 119 gets about 176 slides.
- Slides sets the target for the plan. Auto allows up to 60 planned slides, so a full sermon fits. Passages and long text can take more slides in the finished deck.
- Hark rejects a plan that produces no slides.

## The operator's side

The designs were approved in Figma (file 5hM5XkdqSH3rQ6102zkF7C, Studio rows from y8700). This is what they show.

**The Builder bar.** The first presentation view and the bar above the grid share a draft. Type a brief, paste a sermon or attach a notes file. Add photos if needed. Style shows a grid of 12 previews. Use the arrow keys to move between styles and Enter to choose one. Slides sets a target count. Both default to Auto. Build sends the request online. Cancelling or a failed job keeps the draft. Saving clears it only if the operator hasn’t edited it since starting the job.

**Next to the bar.** Start blank and Import PowerPoint stay one press away, so the bar doesn't become the only way to make a deck.

**The building card.** While a job runs, a card for it sits first in the grid. It shows the title, the stage line and Cancel until saving begins. When the job is done the card becomes the new deck.

**The island.** All states use the same notice, and the stage lines run in this order, showing only the ones that apply: "Reading your notes", "Planning the slides", "Adding the verses", "Laying out slides", "Saving the presentation". There are no time estimates.

- Working: "Hark Builder is making Easter Sunday", the stage line, a progress bar once the size is known, and Cancel. The bar never moves on its own, since a looping animation redraws the whole window on WebKitGTK. Glacier, because it's an action under way and nothing is on air. While the plan is coming in, the line adds the count, "Planning the slides, 7 of 25", or "7 so far" when the count is Auto.
- Done: the deck's name and "Show in Presentations". It doesn't open the Studio or touch Preview.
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

On the operator's machine: no new frontend dependency. The Rust crate adds the `image` decoders (see the crate section above for the measured size). While a job runs, each photo is decoded at full size in turn, off the interface thread, and kept as a thumbnail of about 15 kB. The bar takes at most 12 photos, under the crate's cap of 40. The reply text is the only other memory. Nothing runs when no job is running. Laying out the slides gives the main thread back about every 12 ms, so a Show pressed during a build doesn't wait for it. In Chrome at 4x CPU throttle, a 43-slide notes deck takes about 1.5 s from reply to saved, and the longest task while laying out went from about 1 s to under 0.1 s.

## Tests

- `plan.test.ts`: the cleaner drops unknown roles, turns an empty `point-sub` into a `point`, keeps to the slide limit and the chosen kit.
- `build-kit.test.ts`: every kit builds within 1920×1080, picture slides use only the operator's photos, the deck records its origin.
- `verse.test.ts`: chapter lookup covers a complete range, missing verses and a failed Bible read.
- A property test: random valid and invalid replies always give a deck that fits the slide and keeps to the slide limit.
- `run.test.ts`: progress reaches the store and the island, Cancel calls `claude_cancel` and leaves no deck, each error kind gives its message, a second start while running is refused, and the notes stage shows only when there are notes.
- `island.test.ts` and `island.test.tsx`: a busy notice updated in place keeps its place and isn't read out again when quiet, and the bar and the amber-icon error render.
- Live: with the intelliq key in `HARK_CLAUDE_KEY`, run the Hark Builder on briefs and sermon notes. Render the decks with the SlideView harness into contact sheets and check them by eye: readable, on brand, nothing missing.
