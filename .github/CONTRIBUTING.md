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

Open devtools in the app window with F12, or Cmd+Option+I on a Mac. For Rust logs, set `RUST_LOG`:

```sh
RUST_LOG=hark_detection=debug,hark_stt=debug bun run tauri dev
```

Detection and transcription stream asynchronously. Filtering logs by crate is usually quicker than a debugger.

## Before you open a pull request

Run the checks. Nothing runs them for you on commit.

```sh
bun run typecheck
bun run lint
bun run test
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo fmt --check && cargo test
```

Then use the app. Type checks don't catch a slide that renders wrong on the projector.

- For UI changes, try both themes (Light and Booth) and a narrow piece size. Attach a screenshot or a short recording.
- For audio, transcription or detection, run at least one pass with a real voice into a real mic. These paths depend on timing and break quietly.
- For output, check the room window and the stage display. For NDI, check it in a receiver such as OBS or NDI Studio Monitor.
- Say which platforms you tested on. Hark ships on macOS, Windows and Linux, and most people can only test one.

## How Hark should behave

[documentation/how-hark-works.md](../documentation/how-hark-works.md) is the spec for the interface. A few rules from it come up in review a lot:

- Nothing reaches the room without the operator choosing it, unless they turned on automatic showing.
- Red means on air. Don't use it for errors, deletes or anything else. Errors and warnings are amber.
- Hark talks to the operator through the island. Don't add toasts or pop-up banners.
- Use the Mono tokens in `src/index.css`, not raw colours. Text never goes below 13 px.
- Button labels say what they do: "Send Verse 1 to Preview", not "Send". Wording is British English.

## Code

- TypeScript is formatted by Prettier and linted by ESLint. State lives in zustand stores under `src/stores/`, and imports use the `@/` alias.
- Keep work out of React effects when it doesn't belong to a component. Listening to Tauri events, timers and keyboard handling belong in plain modules or stores.
- Read hot values such as the mic level with `store.subscribe` and write them to the DOM. Don't put them in React state.
- Rust is formatted by rustfmt and must pass clippy with warnings as errors. Follow the error handling and async patterns already in the workspace. Ask before adding a new runtime, error crate or serialisation library.
- Every new dependency, JS or Rust, needs a reason in the pull request. A few lines of our own code usually beat a package.
- Write comments only when the reason for the code isn't obvious from reading it.
- `src-tauri/tauri.conf.json` and the Tauri command list are security boundaries. Read [SECURITY.md](SECURITY.md) before changing either.

## Commits and pull requests

Commit messages and pull request titles use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: show hymn number matches in the island
fix: stop the video restarting when a slide changes
perf: load the slide designer only when it opens
```

The types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test` and `chore`. Use the imperative, keep the first line under 72 characters, and say what changed and why rather than which files moved.

Keep each pull request to one change. Branch from `main`, fill in the template, and link the issue if there is one. Small commits during review are fine, because pull requests are squashed when merged.

For a new feature, open an issue first so we can agree it's wanted and roughly how it should work. Pull requests that rearrange code with no change in behaviour are usually declined. A refactor that fixes a bug or makes something measurably faster is welcome on its own.

You can use AI tools. You're still the author, so read, understand and test everything you submit, and be ready to explain any line of it in review.

## Questions and reports

Bugs, feature ideas and questions go in [issues](https://github.com/hijacker-mills/hark/issues/new/choose). A recording or exact steps gets a bug fixed much faster. Security problems go by email, as described in [SECURITY.md](SECURITY.md), never in a public issue.

Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md).
