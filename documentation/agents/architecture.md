# How Hark is built

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

## How it works

The Rust side is a Tauri app (`src-tauri/src`) over a workspace of crates:

- `audio` captures the mic with cpal, runs voice activity detection and level metering.
- `stt` turns speech into text with Whisper offline or Deepgram online.
- `detection` finds verses from direct references, from paraphrase through local embeddings over every verse, and from reading mode once a chapter is announced. It also catches hymn numbers and song titles.
- `bible` reads `hark.db` (SQLite): translations, cross references, hymnals and songs, plus search.
- `broadcast` sends frames to NDI.
- `api` runs the OSC and HTTP servers and the phone page.
- `notes` (`hark-notes`) is the Hark Cloud client: sign-in, the saved session and sermon summaries.
- `decks` (`hark-decks`) keeps presentations on disk, with their pictures and fonts, and reads and writes `.harkpres`.
- `pptx` (`hark-pptx`) turns a PowerPoint file into Hark slides.
- `claude` (`hark-claude`) asks the model for a Hark Builder plan and reads dropped notes files. A release build bakes in the key from the `HARK_CLAUDE_KEY` environment variable. Without it the Builder says this copy was built without it.

`src-tauri/src/commands/` has one module per area, called from the frontend with `invoke`. Rust pushes state to the frontend with events (`src-tauri/src/events.rs`).

On the frontend, `src/main.tsx` boots through `src/lib/boot.tsx`. Stores hydrate, then `startEngine` (`src/engine/index.ts`) starts each part in its `parts` table: transcription, mic, detection, sermon, keys, remote, outputs, desks, songs, countdown, program video and the rest. A part that fails to start is reported and the rest still run. Components read Zustand stores (`src/stores/`) and call actions. They don't own behaviour.

The output windows are separate entries (`output.html`, `stage.html`, through `src/screen-root.tsx`) and stay in sync with the main window through events. Every operator message goes through `notify` (`src/engine/notify.ts`) to the island.

## Where code lives

- `src/engine/` is runtime behaviour: backend events, detection policy, the sermon loop, keys, remote and outputs.
- `src/stores/` holds Zustand state and actions. `src/desks/` is the desk model and store. `src/search/` is the search model.
- `src/components/` is the UI. `ui/` holds the shared controls, `shell/` the top bar, island and first launch, `panels/` the pieces, `broadcast/` the output rendering and Screens window, `studio/` and `presentation/` the editors, `settings/` the Settings pages.
- `src/lib/` holds pure helpers and small hooks. Logic that can be a function of its inputs belongs here, with a test beside it. `src/lib/ai-deck/` runs Hark Builder jobs and `src/lib/kits/` holds the designer kits it builds from ([spec](../ai-decks-spec.md)).
- A part that outgrew one file is a folder with one file per job, and the file it came from stays as the way in: `src/stores/schedule-store.ts` exports what the rest of Hark may use from `src/stores/schedule/`. Import from the way in, not from inside the folder. The files in a folder never import each other in a circle.
- `src-tauri/` is the Rust app and crates. `data/` has the scripts that build `hark.db` and the models. `documentation/` has the docs.
