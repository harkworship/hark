# Hit every surface

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

The most common defect here is a change that works on the path you tried and is missing or broken everywhere else. Before calling work done, walk this list and say which entries applied. Then prove it with [Testing and verifying](testing.md).

- **Ways in.** An action usually has several: a button in the piece, the piece's menu, a key (`src/lib/hotkeys.ts`, rebindable in Settings > Shortcuts and listed in the shortcuts overlay), the island card, remote control over OSC and HTTP (`src-tauri/crates/api`), and the phone page (`src-tauri/crates/api/src/remote.html`). Fixing one isn't fixing the feature. A new key needs a default, a Settings entry and an overlay line.
- **Outputs.** A change to what's on screen has to reach the main screen, the stage display and NDI where it should. Check the output itself, not the Preview card or the Studio canvas. Things that looked right in the editor have failed to reach the projector before.
- **Content kinds.** Verse, hymn, song, deck slide, image, video, countdown, sermon summary and blank all travel the same path with different shapes. Theme and render changes need each kind taken live once.
- **Reverse states.** Every way in needs a way out and a way to see it. Start needs stop. Blank needs unblank. Hide needs a way to bring it back. A one-way door is a bug.
- **Async lifecycles.** This is where most recent bugs came from. Mic, transcription, NDI, remote servers and lookups all start and stop over IPC. For each one, ask what happens when a newer request replaces it, when it fails after the operator has moved on, when a reply lands late, and when the app closes halfway. The UI must show the real state, and controls stay locked until every start and stop has replied.
- **Fit.** The main window has to work from 1280 wide down to small laptop heights. `src/index.css` defines the height variants (`low`, `short`, `tight`, `cramped`, `squeezed`). Fixed content never scrolls; only real lists do. Dialogs that can't fit scale down through `src/lib/use-fit-scale.ts`.
- **Themes and access.** Light and Booth, reduced motion, forced colours, keyboard only. Everything that opens closes with Escape and returns focus. Hit targets are at least 36 px.
- **Platforms.** Windows, macOS and Linux differ in paths, Cmd versus Ctrl (`IS_MAC` in `src/lib/keys.ts`), Option+digit typing symbols on a Mac (match on `e.code`), audio devices and where native libraries like NDI live. PowerPoint COM exists only on Windows.
- **Saved files.** Settings, schedules, desks, themes and decks are on operators' disks already. Change a shape and old files still have to load. Saved files go through shape checks and migrations (`src/lib/saved-shape.ts`, `src/lib/presentation-migrate.ts`, the schedule migration).
- **Cost.** Say what the change adds to startup, memory, the main bundle and work per transcript word or per frame. If you can't say, measure it. See [Performance](performance.md).
- **Docs.** Check whether the change makes `documentation/` wrong. [Writing docs](writing-docs.md) says what belongs there.
