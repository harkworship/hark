# Contributing to Hark

Thanks for helping. Hark runs live in front of a congregation, so the bar is "would I trust this on a Sunday morning". This page covers how to get a build going, what to check before a pull request, and what's likely to get merged.

## Getting a build

Follow [Building from source](../README.md#building-from-source) in the README. In short:

```sh
bun install
bun run setup:all      # Bibles, hymnals, database, models, embeddings
bun run tauri dev
```

If you're only touching UI, you can skip most of `setup:all`. Verse detection, Bible search and the output windows need the database and embeddings, so build those before working on anything there. NDI's SDK isn't in git: without it NDI says it isn't available and the rest of Hark works. `bun run download:ndi-sdk linux` (or `windows`, `macos`) fetches it from NDI into `sdk/ndi/`, and installer builds need it.

Open devtools in the app window with Ctrl+Shift+I, or Cmd+Option+I on a Mac. For Rust logs, set `RUST_LOG`:

```sh
RUST_LOG=hark_detection=debug,hark_stt=debug bun run tauri dev
```

Detection and transcription stream asynchronously. Filtering logs by crate is usually quicker than a debugger.

## Before you open a pull request

Run the checks:

```sh
bun run typecheck
bun run lint
bun run format:check
bun run test
cd src-tauri && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

GitHub runs them again on your pull request, with the Rust tests on Linux, Windows and macOS. It also builds Hark and runs a short service on it: a verse, a hymn, a slide and a picture go through Preview to the room's screen, and the check fails if the room ever shows something nobody pressed for. "Safe to merge" turns green once everything has passed, and we don't merge before it does.

On Linux you can run that service yourself, once you've built the database and model above. It opens on a hidden screen with its own files, so your own Hark is left alone. It needs `xvfb` installed.

```sh
bunx vite build
(cd src-tauri && cargo build --features tauri/custom-protocol)
bun run scripts/try-service.ts src-tauri/target/debug/Hark evidence
```

If a check gets in the way, fix what it found. Skipping a test, turning a rule off or loosening the check itself needs a reason in the pull request, and we'll read it closely.

Then use the app. No check catches everything, such as a slide that looks wrong on a real projector.

- For UI changes, try both themes (Light and Booth) and a narrow piece size. Attach a screenshot or a short recording.
- For audio, transcription or detection, run at least one pass with a real voice into a real mic. These paths depend on timing and break quietly.
- For output, check the room window and the stage display. For NDI, check it in a receiver such as OBS or NDI Studio Monitor.
- Say which platforms you tested on. Hark ships on macOS, Windows and Linux, and most people can only test one.

## How Hark should behave

[documentation/how-hark-works.md](../documentation/how-hark-works.md) is the spec for the interface. A few rules from it come up in review a lot:

- Nothing reaches the room without the operator choosing it, unless they turned on automatic showing.
- Red means on air. Don't use it for errors, deletes or anything else. Errors and warnings are amber.
- Hark talks to the operator through the island. Don't add toasts or pop-up banners.
- Use the Mono tokens in `src/index.css`, not raw colours. Text never goes below 11 px, and that is for the smallest details only: labels are 13 px and body text is 14 px.
- Button labels say what they do: "Send Verse 1 to Preview", not "Send". Wording is British English.

## Code

- TypeScript is formatted by Prettier and linted by ESLint. State lives in zustand stores under `src/stores/`, and imports use the `@/` alias.
- Keep work out of React effects when it doesn't belong to a component. Listening to Tauri events, timers and keyboard handling belong in plain modules or stores.
- Read hot values such as the mic level with `store.subscribe` and write them to the DOM. Don't put them in React state.
- Rust must pass clippy with warnings as errors. Match the formatting around your change and don't run `cargo fmt` on whole files: the code isn't rustfmt-clean yet, so it would bury your change. Follow the error handling and async patterns already in the workspace. Ask before adding a new runtime, error crate or serialisation library.
- Every new dependency, JS or Rust, needs a reason in the pull request. A few lines of our own code usually beat a package. GitHub checks each one for known security holes, and the ones that ship for a licence we allow ([deny.toml](../src-tauri/deny.toml)).
- Write comments only when the reason for the code isn't obvious from reading it.
- `src-tauri/tauri.conf.json` and the Tauri command list are security boundaries. Read [SECURITY.md](SECURITY.md) before changing either.

## Commits and pull requests

Commit messages and pull request titles are plain sentences that say what changed for the operator:

```
Show hymn number matches in the island
Stop the video restarting when a slide changes
Load the slide designer only when it opens
```

Use the imperative and leave out prefixes such as `feat:`. The body says why, rather than which files moved.

Keep each pull request to one change. Branch from `main`, fill in the template, and link the issue if there is one. Small commits during review are fine. Pull requests go in with a merge commit, so give each commit a title that still makes sense a year from now.

For a new feature, open an issue first so we can agree it's wanted and roughly how it should work. Pull requests that rearrange code with no change in behaviour are usually declined. A refactor that fixes a bug or makes something measurably faster is welcome on its own.

You can use AI tools. You're still the author, so read, understand and test everything you submit, and be ready to explain any line of it in review.

## Questions and reports

Bugs, feature ideas and questions go in [issues](https://github.com/harkworship/hark/issues/new/choose). A recording or exact steps gets a bug fixed much faster. Security problems go by email, as described in [SECURITY.md](SECURITY.md), never in a public issue.

Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md).
