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

The main window is made of pieces: Schedule, Transcript, Live captions, Preview, On screen, Search, Slides, Heard today, Sermon timer and Sermon summary. You can move, resize, add and remove them, and save arrangements as desks that you switch with Alt+1 to Alt+9.

B blanks the room without losing what was up. C clears the words and keeps the background. L puts your logo up. Press the same key again to bring the same item back.

[documentation/how-hark-works.md](documentation/how-hark-works.md) covers the full interface, and [documentation/desks.md](documentation/desks.md) covers layouts.

## What it can do

- Detect verses from direct references ("Romans 8:28"), from quoted text, and from paraphrase, using local embeddings over every KJV verse. Reading mode follows along once a chapter is announced ("next verse", "chapter 5").
- Switch translation by voice ("read that in the ASV").
- Catch hymn numbers in the church's chosen hymnal and song titles after a cue like "let's sing".
- Search the Bible by reference or by full text, search songs by number, title or words, and browse media and presentations.
- Import PowerPoint decks and hymnals. [documentation/hymnal-import-format.md](documentation/hymnal-import-format.md) lists the hymnal formats.
- Summarise the sermon into points you can edit and show as slides. This needs a free Hark Cloud account.
- Send output to a second screen, a stage display and NDI at 24, 25, 29.97, 30, 50, 59.94 or 60 fps, with or without alpha.
- Design scripture and song themes with backgrounds, type, shadows and outlines.
- Run from a phone with a 6-digit code, on the same Wi-Fi or through a relay from anywhere, with a pulpit view for the preacher. Stream Deck, TouchOSC and scripts work over OSC and HTTP. See [documentation/remote-control.md](documentation/remote-control.md).

The installer comes with the King James Version, the SDA Hymnal and 173 public domain hymns. More Bibles (BSB, ASV, YLT, Reina-Valera, Darby French, Bíblia Livre, Elberfelder, Chinese Union) and hymnals (Presbyterian Hymnal in English and Twi, New Catholic Hymnal, Catholic Hymnal) are one press of Add away: Bibles in Settings > Bible version, hymnals in Manage hymnals in the Library. They come from [harkworship/hark-packs](https://github.com/harkworship/hark-packs).

## Building from source

You need:

- [Bun](https://bun.sh/) for packages and the setup scripts
- [Rust](https://rustup.rs/) 1.89 or newer
- the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform
- CMake and libclang, because the Whisper build compiles whisper.cpp

Install CMake and libclang:

```bash
brew install cmake                                # macOS
sudo apt install cmake clang libclang-dev libasound2-dev patchelf # Debian, Ubuntu (patchelf for AppImage)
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

1. Download the public domain Bibles (KJV, Reina-Valera, Darby French, Bíblia Livre), the openbible.info cross references and the hymnals.
2. Build `data/hark.db`, the SQLite database with full-text search.
3. Download the embedding model, EmbeddingGemma-300M as 4-bit ONNX (about 200 MB), into `models/embedding`.
4. Export the KJV verses to JSON.
5. Compute an embedding for every verse with the same model, through the Rust `precompute` binary.
6. Download the Whisper model, `ggml-large-v3-turbo-q8_0.bin` (874 MB), into `models/whisper`. Development builds use it from there. Installers leave it out, and the app downloads it when the operator chooses speech on this computer.

The database, models and embeddings are gitignored.

### Run it

```bash
bun run tauri dev           # development build with hot reload
bun run build:bible:starter # KJV + hymnals starter DB for installers
bun run build:installer     # installer with starter DB, model and embeddings
bun run build:appimage      # Linux AppImage, repacked without the host-bound Wayland and PipeWire libraries
```

The first Rust build takes several minutes. Later ones are incremental. `build:installer` and `build:appimage` pass `src-tauri/tauri.bundle.conf.json`, so plain `tauri dev` and `cargo test` don't require the downloaded model or embeddings on disk.

### Speech recognition

Whisper works with no account and no internet once the model is downloaded. It needs a fast computer, so setup and Settings > Speech to text time this computer first and point a slow one at Deepgram. Deepgram needs an API key. Enter the key in Settings. While you work on Hark, `tauri dev` also reads it from a `.env` file at the repo root:

```
DEEPGRAM_API_KEY=your_key
```

For faster Whisper on a GPU, build with the Vulkan backend. The Vulkan SDK only has to be on the build machine.

```bash
bun run tauri build -- --features gpu-whisper
```

### NDI

The NDI SDK isn't in this repo, because NDI's licence doesn't allow it. `bun run download:ndi-sdk linux` (or `windows`, `macos`, or nothing for all three) fetches it from NDI's download server into `sdk/ndi/` once you accept NDI's SDK licence. It needs curl, 7z, cpio and innoextract. Without the SDK, Hark runs and says NDI isn't available. Installer builds need it and stop if it's missing. Installers ship the NDI runtime with NDI's licence, its notices and `EULA-NDI.txt`, so users don't install NDI themselves. NDI® is a registered trademark of Vizrt NDI AB.

### Release builds

After reviewing the NDI SDK licence, a maintainer who accepts it can set the repository variable `NDI_ACCEPT_LICENSE=yes`. Configure the release token and Apple credentials listed in [.github/workflows/release.yml](.github/workflows/release.yml).

To find out whether all five installers still build, open the Release workflow on the Actions page and press Run workflow. It builds and checks them, keeps them on the run for 3 days and makes no release. The same trial runs by itself each night that `main` has changed.

Push a version tag such as `v0.1.0-rc.8` on the reviewed commit to build a candidate. The workflow checks the version, runs the tests and looks for known security holes and unread licences in the packages that ship. It verifies the pinned inputs against [scripts/bundle-inputs.txt](scripts/bundle-inputs.txt). Before packaging, Hark checks that the starter database contains both hymnals, a working search index and the KJV verse IDs the bundled model expects.

Once all five installers pass the build checks, the workflow creates a draft in [harkworship/hark-releases](https://github.com/harkworship/hark-releases) with SHA-256 checksums. Test those downloads on clean machines and rehearse with all three outputs before publishing.

## Working on Hark

```bash
bun run typecheck      # TypeScript 7, the native compiler
bun run lint
bun run test           # vitest
cd src-tauri && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

TypeScript 7 checks types. TypeScript 6 is installed too, because typescript-eslint does not support 7 yet. Drop it once that changes.

The code is laid out like this:

```
src/                 React app: components, hooks, zustand stores, lib
src-tauri/           Tauri shell and Rust workspace
  crates/audio       mic capture and levels (cpal)
  crates/stt         Whisper and Deepgram
  crates/bible       SQLite Bible, full-text search, hymnals
  crates/detection   reference parsing, embeddings search, reading mode, songs
  crates/broadcast   NDI output
  crates/api         phone server, relay client, OSC and HTTP remote control
  crates/notes       the Hark Cloud client: sign-in and sermon summaries
  crates/decks       deck files, safe saving and finding media nothing uses
  crates/pptx        turns PowerPoint files into Hark slides
  crates/claude      the client for the service behind Hark Builder
relay/               Cloudflare Worker that lets phones reach Hark from any network
data/                setup scripts for Bibles, hymnals, models and embeddings
documentation/       product and integration docs
```

Each setup step also has its own script if you only need to rebuild one thing, such as `build:bible`, `download:model`, `precompute:embeddings` or `download:whisper`. They're all in `package.json`.

Read [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a pull request. Security reports go through [.github/SECURITY.md](.github/SECURITY.md).

## License

Hark's code is MIT licensed. See [LICENSE](LICENSE).

Hark ships things other people made, each under its own terms: the EmbeddingGemma model (Gemma Terms of Use, see [NOTICE](NOTICE)), the NDI runtime, Bible text, hymns, fonts and open source libraries. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists them all. Installers carry the same files, plus every dependency's licence text, which `bun run collect:licenses` writes to `licenses/dependencies.txt`.

Hark has permission to redistribute the SDA Hymnal in the installer. Showing a copyrighted hymn or song in a service usually needs a licence such as CCLI or OneLicense, the same as with any presentation software.

Hark started as a fork of [Rhema](https://github.com/openbezal/rhema) by OpenBezal, which is also MIT licensed. Their copyright notice stays in the LICENSE file.
