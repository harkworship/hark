<p align="center">
  <img src="public/hark.svg" alt="Hark" width="120" height="120" />
</p>

<h1 align="center">Hark</h1>

<p align="center">Presentation software for church services. It listens to the preacher and has the verse ready before you've found it.</p>

Hark runs the screens during a service: scripture, hymns, slides, media and countdowns, on the room's projector, a stage monitor for the preacher and an NDI feed for the stream. While it runs it listens to the sermon, transcribes it, and picks out Bible references, hymn numbers and song titles as they're spoken. The operator decides what reaches the room. Hark only makes the right thing one key press away.

It's a desktop app for macOS, Windows and Linux, built with Tauri, React and Rust. Speech recognition runs offline with Whisper or online with Deepgram.

## How a service runs

Everything goes through Preview first. You pick an item from the schedule, a search, the slide strip or the list of verses Hark has heard. It lands in Preview, you check it, and Enter puts it on screen. Red means on air and nothing else does, so if something on the operator screen is red, the room can see it.

When Hark hears "John 3:16" or "turn to hymn 250", a card opens in the island at the top of the window. Shift+Enter shows it straight away, Preview queues it, and Not now dismisses it. Automatic showing is off by default and lives in Settings.

The main window is made of pieces: Schedule, Transcript, Live captions, Preview, On screen, Search, Slides and Heard today. You can move, resize, add and remove them, and save arrangements as desks that you switch with Alt+1 to Alt+9.

B blanks the room without losing what was up. Press it again to bring the same item back.

[documentation/how-hark-works.md](documentation/how-hark-works.md) covers the full interface, and [documentation/desks.md](documentation/desks.md) covers layouts.

## What it can do

- Detect verses from direct references ("Romans 8:28"), from quoted text, and from paraphrase, using local embeddings over every KJV verse. Reading mode follows along once a chapter is announced ("next verse", "chapter 5").
- Switch translation by voice ("read that in the NIV").
- Catch hymn numbers in the church's chosen hymnal and song titles after a cue like "let's sing".
- Search the Bible by reference or by full text, search songs by title or first line, and browse media and presentations.
- Import PowerPoint decks and hymnals. [documentation/hymnal-import-format.md](documentation/hymnal-import-format.md) lists the hymnal formats.
- Summarise the sermon into points you can edit and show as slides. This needs a free Hark Cloud account.
- Send output to a second screen, a stage display and NDI at 24, 30 or 60 fps, with or without alpha.
- Design scripture and song themes with backgrounds, type, shadows and outlines.
- Run from a phone with a 6-digit code, on the same Wi-Fi or through a relay from anywhere, with a pulpit view for the preacher. Stream Deck, TouchOSC and scripts work over OSC and HTTP. See [documentation/remote-control.md](documentation/remote-control.md).

The installer ships with the King James Version (KJV), cross-references, the SDA Hymnal and Popular Hymns; additional Bibles and hymnals install with one press inside Hark. Development builds can include ten translations (KJV, NIV, ESV, NASB, NKJV, NLT, AMP, Spanish RV, French JND and Portuguese Bíblia Livre) and the Twi SDA hymnal with the Nkekaho supplement.

## Building from source

You need:

- [Bun](https://bun.sh/) for packages and the setup scripts
- [Rust](https://rustup.rs/) 1.77.2 or newer
- the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform
- Python 3, for the licensed translations
- CMake and libclang, because the Whisper build compiles whisper.cpp

Install CMake and libclang:

```bash
brew install cmake                                # macOS
sudo apt install cmake clang libclang-dev patchelf # Debian, Ubuntu (patchelf for AppImage)
sudo pacman -S llvm clang cmake patchelf          # Arch (patchelf for AppImage)
```

On Windows, install Visual Studio 2022 with the "Desktop development with C++" workload, then run this from the repo root:

```powershell
bun install
bun run setup:windows
```

It installs LLVM and CMake with winget and sets `LIBCLANG_PATH`. Open a new terminal afterwards so the variable is picked up.

### Setup

```bash
git clone https://github.com/harkworship/hark.git
cd hark
bun install
bun run setup:all
```

`setup:all` builds everything Hark needs that isn't in the repo. It skips any step whose output already exists, and `--force` reruns all of them. The steps, in order:

1. Create a Python virtualenv in `.venv` for the Bible Gateway download.
2. Download the Bible translations, the openbible.info cross references and the hymnals.
3. Build `data/hark.db`, the SQLite database with full-text search.
4. Download the embedding model, EmbeddingGemma-300M as 4-bit ONNX (about 200 MB), into `models/embedding`.
5. Export the KJV verses to JSON.
6. Compute an embedding for every verse with the same model, through the Rust `precompute` binary.
7. Download the Whisper model, `ggml-large-v3-turbo-q8_0.bin` (874 MB), into `models/whisper`. Development builds use it from there. Installers leave it out, and the app downloads it when the operator chooses speech on this computer.

The database, models and embeddings are gitignored.

### Run it

```bash
bun run tauri dev           # development build with hot reload
bun run build:bible:starter # KJV + hymnals starter DB for installers
bun run build:installer     # installer with starter DB, model and embeddings
bun run build:appimage      # Linux AppImage, repacked without the host-bound Wayland and PipeWire libraries
```

The first Rust build takes several minutes. Later ones are incremental. `build:installer` and `build:appimage` pass `src-tauri/tauri.bundle.conf.json`, so plain `tauri dev` and `cargo test` don't require the downloaded model or embeddings on disk.

`bash scripts/fetch-bundle-inputs.sh` downloads the exact starter DB, model and embeddings that releases ship, if you have access to this repo's releases.

### Releasing

Bump `version` in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, merge, then tag main:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

The Release workflow builds the Windows, Mac (Apple silicon and Intel) and Linux installers and puts them on a draft release in [harkworship/hark-releases](https://github.com/harkworship/hark-releases). Write what changed and publish it there. A tag with a suffix, like `v0.2.0-rc.1`, makes a pre-release for testing. The secrets it needs are listed at the top of `.github/workflows/release.yml`.

### Speech recognition

Whisper works with no account and no internet once the model is downloaded. It needs a fast computer, so setup and Settings > Speech time this computer first and point a slow one at Deepgram. Deepgram needs an API key. Enter the key in Settings, or put it in a `.env` file at the repo root:

```
DEEPGRAM_API_KEY=your_key
```

For faster Whisper on a GPU, build with the Vulkan backend. The Vulkan SDK only has to be on the build machine.

```bash
bun run tauri build -- --features gpu-whisper
```

### NDI

The NDI 6 runtime libraries for Linux, Windows and macOS live in `sdk/ndi/`, taken from NDI's official SDK, and the installers ship them with Hark, so users don't install NDI themselves. `bun run download:ndi-sdk` fetches a newer SDK from NDI's download server; it needs curl, 7z, cpio and innoextract and asks you to accept NDI's SDK license first. NDI® is a registered trademark of Vizrt NDI AB.

## Working on Hark

```bash
bun run typecheck      # TypeScript 7, the native compiler
bun run lint
bun run test           # vitest
cd src-tauri && cargo clippy --all-targets && cargo test
```

TypeScript 7 checks types. TypeScript 6 is installed too, because typescript-eslint does not support 7 yet. Drop it once that changes.

The code is laid out like this:

```
src/                 React app: components, hooks, zustand stores, lib
src-tauri/           Tauri shell and Rust workspace
  crates/audio       mic capture and levels (cpal)
  crates/stt         Whisper and Deepgram
  crates/bible       SQLite Bible, full-text search, cross references, hymnals
  crates/detection   reference parsing, embeddings search, reading mode, songs
  crates/broadcast   NDI output
  crates/api         phone server, relay client, OSC and HTTP remote control
  crates/notes       the Hark Cloud client: sign-in and sermon summaries
relay/               Cloudflare Worker that lets phones reach Hark from any network
data/                setup scripts for Bibles, hymnals, models and embeddings
documentation/       product and integration docs
```

Each setup step also has its own script if you only need to rebuild one thing, such as `build:bible`, `download:model`, `precompute:embeddings` or `download:whisper`. They're all in `package.json`.

Read [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a pull request. Security reports go through [.github/SECURITY.md](.github/SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

Hark started as a fork of [Rhema](https://github.com/openbezal/rhema) by OpenBezal, which is also MIT licensed. Their copyright notice stays in the LICENSE file.
