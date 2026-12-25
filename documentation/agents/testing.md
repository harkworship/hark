# Testing and verifying

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

- `bun run typecheck` runs the TS 7 native compiler (`tsc -b`). Vite builds don't typecheck, so a green build proves nothing about types.
- `npx eslint <files>` and `npx vitest run <files>` while you iterate. Run the whole suite once, from your worktree, before you hand back.
- `cargo clippy -p <crate> --all-targets` and `cargo test -p <crate>`. Clippy pedantic is on and the workspace has no warnings, so any you see is yours. The pull request checks refuse one. Fix the code, or use `#[expect(clippy::..., reason = "...")]` where the rule is wrong for that spot.
- Test behaviour that can break: detection and reference parsing, take and blank logic, start and stop races, saved file shapes and migrations, remote command parsing, and whatever logic a bug fix changed. Skip tests for what types guarantee, copy text, and props rendered to static markup.
- Extend before you add. If a test or table already covers the behaviour, add a row or an assertion there.
- Test at the lowest layer that fails on `main`. Don't repeat the case in a wrapper test or at each call site.
- A logic, state or race bug gets a failing test first, then the fix. A purely visual bug gets before and after screenshots, Light and Booth, and no test.
- No sleeps or wall-clock waits in tests. Use fake timers, resolve the promise you're waiting on, or await the store change. [`src/test/clock.ts`](../../src/test/clock.ts) has `pass(ms)` to move a faked clock on and `until(check)` for the few things it can't move, such as a file loading. Every test has the same 30 second limit, set in `vite.config.ts` so a busy machine can't fail a good test. Never raise it in a test file: a test that gets near it is waiting on something real.
- The tests in each file run in a new order every time, so each one sets up what it needs and passes by itself. A run prints `Running tests with seed "N"` at the top, and `--sequence.seed=N` runs that order again.
- jsdom isn't Chrome. Selection, carets, `contentEditable`, paste, layout and canvas behave differently. For editing and layout work, run the real flows in Chrome (select across paragraphs, select all, an emptied box, a caret inside a styled run) and then read the saved model, not just the DOM.
- Before calling UI work done, list what your diff deletes and confirm each capability still exists somewhere. Walk undo and redo through save. Try 1024 wide with every drawer and side panel open. Take each affected content kind live and look at the output.
- Check the cost. Compare `npx vite build` chunk sizes with `main`, and for anything on the live screen or in a hot path, measure as described in [Performance](performance.md).
- Green checks aren't a rating. When you report on work, give an honest score out of 10 for the exact commit, with what holds it back. 9.5 is the bar for handing work on.
