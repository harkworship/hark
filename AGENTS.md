# Hark

Hark is presentation software for church services. It runs the room's screens (scripture, hymns, songs, slides, media, countdowns) on a projector, a stage display for the preacher and an NDI feed for the stream. While it runs, it listens to the sermon, transcribes it, and spots Bible references, hymn numbers and song titles as they're spoken, so the right thing is one key press away.

It's a Tauri 2 desktop app for Windows, macOS and Linux. Rust does audio, speech, detection, the Bible database, NDI and remote control. React 19, Zustand and Tailwind 4 do the interface.

## What we never compromise on

Hark runs live, in front of a congregation, usually in the hands of one volunteer who learned it last week. Every rule below comes from that.

### 1. Nothing reaches the room by accident

Everything goes through Preview, then Show. Detection, remote control, the phone page, keys and automatic showing all take the same path to the screen, and all of them respect Blank. A wrong or stale slide in front of a room is the worst bug Hark can have. Treat any new way onto the screen with suspicion until you've traced it through the take path.

### 2. Red means on air, and nothing else

Red (#FF3B30) only ever marks what the room can see. Glacier (#38D6FF) is for actions and for "Hark is hearing". White is selected. Amber is something wrong. Delete is a plain button with a bin icon, never red. One Glacier primary per view. If you put red on anything that isn't live, an operator will think the room can see it.

### 3. Light and fast, on the worst laptop in the building

Speed is a feature here, maybe the main one. A verse that shows up a second late is a verse the preacher has already moved past. Hark has to feel instant on an old i3 laptop with 8 GB of RAM, a 1366x768 screen and no internet, while Whisper, detection and three outputs run at the same time for 90 minutes. Whisper and the verse embeddings run locally. Deepgram and Hark Cloud are optional, and when they fail Hark says so and keeps going.

Every change is weighed by what it costs in milliseconds, megabytes and bundle size, and you should be able to say what it costs. Slow and heavy is a bug, even when it works. [Performance](documentation/agents/performance.md) has the budgets.

### 4. Honest under pressure

The operator is mid-service and can't read logs. A spinner that never ends, a button that fails silently, "Nothing found" when the search actually errored, a switch that shows on while the thing behind it failed to start: each of these is a real bug, not polish. Hark speaks through one place, the island at the top centre. Messages say what happened and what to do, in plain words.

## How to approach work here

Understand the real constraint, then build the smallest thing that makes the right behaviour obvious. Don't keep complexity because it's already there, and don't add machinery because it looks thorough. Measure twice, cut once, and still prefer the version you don't have to build. Fight scope creep. Honour what the developer asked for, at the size they asked for it.

Treat this file as good defaults, not law. The developer can override any of it. If a rule here fights the task in front of you, say so plainly and get a yes before breaking it.

Most changes here are made by agents, often several at once in parallel worktrees on one shared machine. Be careful with anything shared: processes, ports, `node_modules`, the cargo target folder, the git stash, and the developer's own copy of Hark.

## Glossary

Use these words, and use them the same way every time.

- **you** is the agent reading this file.
- **we** and **maintainers** are the people building Hark.
- **operator** is the person running the screens during a service.
- **room** is everyone looking at the main screen. "Reaches the room" means it's on air.
- **Preview** is the staging monitor. Only the operator sees it.
- **On screen** is what the room sees now. Older code calls it program or live.
- **take** or **Show** moves Preview to On screen. **Blank** hides the screen and keeps what was up; pressing it again brings the same item back. **Clear** takes the words off and keeps the background, and pressing it again brings them back. Only one of the two is ever on.
- **outputs** are the main screen (`live-output` window), the stage display (`stage-display` window) and the NDI feed.
- **heard** means detection found something in the sermon: a verse, a hymn number or a song title. It opens a card in the island.
- **island** is the notice area at the top centre. All operator messages go through it.
- **piece** is one movable, resizable part of the main window (Schedule, Transcript, Preview, On screen, Search, Slides, Heard today, Live captions, Sermon summary, Sermon timer).
- **desk** is a saved arrangement of pieces, switched with Alt+1 to Alt+9.
- **Light** and **Booth** are the two interface themes. Booth is the dark one for sound booths.
- **Mono** is the design system. Its tokens live in `src/index.css`.
- **Studio** is the shared editor shell for slides, scripture themes and song themes.
- **deck** is a presentation. `.harkpres` is Hark's own deck format.
- **engine** is `src/engine/`, everything the main window does outside of rendering.

## The ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, or `kill` a PID you found by matching a name or path. Other agents' dev servers, builds and Hark instances run on this machine. Kill a PID you captured when you started it, or the owner of your port from `ss -ltnpH "sport = :PORT"` after checking `/proc/<pid>/cwd` is your worktree. The same goes for wait loops: `pgrep -f "pattern"` matches its own shell's command line and never ends. Wait on a PID or a done file.
2. **Touching real Hark data.** The app keeps settings, schedules, decks and themes under its data folder (`com.hijackermills.hark` in the OS data dir, `~/.local/share/` on Linux). Copying from it is fine and makes good test data. Never run a dev build against it, never edit it, never clean it up. On a test machine, check for a running build first and install yours beside it with its own profile folder, never over it.
3. **Reinstalling `node_modules`.** `bun.lock` is the lockfile. Worktrees symlink `node_modules` to the main checkout's, so an install in one changes tools for every agent. Run tools with `npx` (`npx vitest`, `npx eslint`, `npx prettier`). Never run `pnpm <script>`: it re-resolves past `bun.lock` and leaves a `pnpm-lock.yaml` behind.
4. **`git stash` in a worktree.** The stash is shared by every worktree of the repo, so you can pop another agent's changes. To check that a test fails without your fix, copy your file aside, write the old version over it with `git show origin/main:path > path`, run the test, then copy yours back and check `git diff`.
5. **Wrecking the cargo cache.** Never `cargo clean`. It costs every agent a full rebuild. Never `cargo fmt` whole files either: the repo isn't fmt-clean and the churn buries your change. Worktrees share one target folder, so if a Rust error doesn't match the source you're looking at, `touch src-tauri/crates/*/src/lib.rs` and rebuild.
6. **Running the whole test suite from the main checkout.** Vitest only excludes `**/.worktrees/**`, so from the main checkout it also runs the stale tests inside `.claude/worktrees/`. Run tests from your own worktree, and pass file paths while you iterate.

## The guides

This file holds what every agent needs on every task. The rest lives in `documentation/agents/`. Open the guide before you start the kind of work it covers, not after.

| Guide                                                     | Read it when                                                                                                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Performance](documentation/agents/performance.md)        | Always, before changing anything on the live screen, the outputs, detection, a hot path, or adding a dependency. Budgets, how to stay inside them, how to measure |
| [Hit every surface](documentation/agents/surfaces.md)     | Before calling any feature or fix done. Ways in, outputs, content kinds, async lifecycles, fit, platforms, saved files                                            |
| [Running Hark](documentation/agents/running.md)           | Before starting a dev server, the app, a Rust build or a second worktree                                                                                          |
| [Testing and verifying](documentation/agents/testing.md)  | Before writing tests and before handing work back                                                                                                                 |
| [Pull requests](documentation/agents/pull-requests.md)    | Before committing, and always before opening a PR. Screenshot and video evidence, how to attach it, the body template                                             |
| [How Hark is built](documentation/agents/architecture.md) | When you need to find where something lives or how Rust, the engine, stores and outputs fit together                                                              |
| [Code style](documentation/agents/code-style.md)          | Before writing frontend or Rust code. Tokens, components, copy, motion, comments                                                                                  |
| [Writing docs](documentation/agents/writing-docs.md)      | Before adding or changing anything in `documentation/`                                                                                                            |

## Before you call it done

1. Walk [Hit every surface](documentation/agents/surfaces.md) and say which entries applied.
2. Say what the change costs, measured where it matters ([Performance](documentation/agents/performance.md)).
3. Run the checks in [Testing and verifying](documentation/agents/testing.md) and give an honest score for the exact commit.
4. If a PR is wanted, capture the evidence first ([Pull requests](documentation/agents/pull-requests.md)).
