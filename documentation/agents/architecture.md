# How Hark is built

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

## How it works

The Rust side is a Tauri app (`src-tauri/src`) over a workspace of crates:

- `audio` captures the mic with cpal, runs voice activity detection and level metering.
- `stt` turns speech into text with Whisper offline or Deepgram online.
- `detection` finds verses from direct references, from paraphrase through local embeddings over every verse, and from reading mode once a chapter is announced. It also catches hymn numbers and song titles.
- `bible` reads `hark.db` (SQLite): translations, hymnals and songs, plus search.
- `broadcast` sends frames to NDI.
- `api` runs the OSC and HTTP servers and the phone page.
- `notes` (`hark-notes`) is the Hark Cloud client: sign-in, the saved session and sermon summaries.
- `decks` (`hark-decks`) keeps presentations on disk, with their pictures and fonts, and reads and writes `.harkpres`.
- `pptx` (`hark-pptx`) turns a PowerPoint file into Hark slides.
- `claude` (`hark-claude`) asks the model for a Hark Builder plan and reads dropped notes files. A build made with `HARK_CLAUDE_KEY` set bakes that key in. The release workflow never passes it, since a key inside a public download can be pulled out, so released copies say they were built without the Builder.
- `installer` is the window that installs Hark when it's opened from its disk image on a Mac or a downloaded AppImage on Linux. It runs before anything else in Hark starts, and its page is `install.html`. Windows shows the same scenes from `src-tauri/windows/`.

`src-tauri/src/commands/` has one module per area, called from the frontend with `invoke`. Rust pushes state to the frontend with events (`src-tauri/src/events.rs`).

One Hark runs per data folder (`src-tauri/src/one_copy.rs`), because each keeps its files in memory and writes them whole. When the main window is asked to close, the page saves and may ask a question first. If the page has crashed and never answers, Hark ends without it after a few seconds (`src-tauri/src/quit.rs`).

On the frontend, `src/main.tsx` boots through `src/app/boot.tsx`. Stores hydrate, then `startEngine` (`src/engine/index.ts`) starts each part in its `parts` table: transcription, mic, detection, sermon, keys, remote, outputs, desks, songs, countdown, program video and the rest. A part that fails to start is reported and the rest still run. Components read Zustand stores (`src/stores/`) and call actions. They don't own behaviour.

The output windows are separate entries (`output.html`, `stage.html`, through `src/screen-root.tsx`) and stay in sync with the main window through events. They load none of its stores or engine, which `src/test/imports.test.ts` checks. Every operator message goes through `notify` (`src/engine/notify.ts`) to the island.

## Where code lives

- `src/engine/` is runtime behaviour: backend events, detection policy, the sermon loop, keys, remote and outputs. `src/engine/ai-deck/` runs Hark Builder and New look jobs ([spec](../ai-decks-spec.md)).
- `src/app/` starts the main window: `boot.tsx` and `App.tsx`.
- `src/stores/` holds Zustand state and actions. `src/desks/` is the desk model and store. `src/search/` is the search model and the Bible and song lookups behind it. Open a saved file with `autoSave: false`. Hark writes it whole (`src-tauri/src/saved_files.rs`), where the store plugin would empty it first.
- `src/components/` is the UI. `ui/` holds the shared controls, `shell/` the top bar, island and first launch, `panels/` the pieces, `broadcast/` the output rendering and Screens window, `studio/` and `presentation/` the editors, `settings/` the Settings pages.
- `src/lib/` holds pure helpers and small hooks. Logic that can be a function of its inputs belongs here, with a test beside it. `src/lib/kits/` holds the designer kits Hark Builder builds from.
- A part that outgrew one file is a folder with one file per job, and the file it came from stays as the way in: `src/stores/schedule-store.ts` exports what the rest of Hark may use from `src/stores/schedule/`. Import from the way in, not from inside the folder. The files in a folder never import each other in a circle.
- `src-tauri/` is the Rust app and crates. `data/` has the scripts that build `hark.db` and the models. `documentation/` has the docs.

## Which way imports go

Files only import from their own step or a step below it, and never in a circle. `src/test/imports.test.ts` fails when one does, and names the files.

```
top of src        main.tsx, screen-root.tsx and the page entries
app/              starts the main window
components/       what the operator sees
hooks/            React hooks the components share
engine/           what Hark does while it runs
search/, desks/   models with a store of their own
stores/, lib/, types/
```

`engine/island.ts` with its parts in `engine/island/`, `engine/notify.ts` and `engine/tauri.ts` are the exception. Any file may tell the operator something or listen to the backend.

When a helper needs something above it, move the helper up or pass the thing in. Don't add an exception.
