# Running Hark

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

- `bun install` installs. In an agent worktree, symlink the main checkout's `node_modules` instead.
- `bun run setup:all` builds the Bible database, hymnals and models that aren't in git. It skips steps whose output exists. The README covers prerequisites.
- Frontend only: `npx vite --port <port> --strictPort`. Pick your own port. 3000 is the config default and usually belongs to someone else. Stop it by the PID that owns your port.
- Full app: `bun run tauri dev`. It needs a display, and the shared dev server has none.
- Give a dev build its own data folder: `bun run tauri dev --config '{"identifier":"com.hijackermills.hark.dev"}'`. Without it the build uses the installed Hark's data, and won't open while that one is open.
- Without Tauri, the frontend boots in headless Chrome with a fake Tauri bridge injected as an init script. Every unknown command must return a shape-aware default (`plugin:store|get` returns `[value, exists]`, lists return `[]`), or boot crashes or fills the island with errors.
- Rust commands run from `src-tauri`. Prefer `-p <crate>` (`hark-detection`, `hark-bible`, `hark-audio`, `hark-stt`, `hark-broadcast`, `hark-api`, `hark-notes`, `hark-decks`, `hark-pptx`, `hark-claude`) over the whole workspace. On the shared dev server, export `RUSTUP_HOME=/home/ubuntu/.rustup-hark` and put `~/.cargo/bin` on `PATH` first.
- Run long jobs from your own shell so they end with your session. Don't detach them with `nohup`, `setsid` or `tmux` unless asked.
- Need another checkout? `git worktree add` it beside this one and remove it when you're done. Finished worktrees fill the disk fast.
