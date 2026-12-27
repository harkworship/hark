# Performance

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

Hark is judged by how it feels at minute 85 of a service on a cheap laptop, not at minute one on this server. These are the budgets. Breaking one needs a measurement and a yes from the developer.

| What                                      | Budget                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| Take (Enter or Show) to the output window | the next frame, under 50 ms                                             |
| Key press or click to visible feedback    | under 100 ms                                                            |
| Typing in Search                          | no dropped frames, results under 100 ms                                 |
| Heard card after the words are spoken     | as fast as detection allows, never held up by the UI                    |
| Output windows and NDI                    | steady at the chosen rate (24 to 60 fps), no dropped frames             |
| Cold start to a usable main window        | under 3 s, with models loading after the window is up                   |
| Idle, nothing listening                   | close to 0% CPU, no timers firing for nothing                           |
| Memory over a 90-minute service           | flat. Growth is a leak                                                  |
| Main bundle                               | only what the live screen needs. Every other window loads on first open |

How to stay inside them:

- **Keep the main window small.** Studio, the theme designer, Settings and anything else that isn't the live screen load on first open (`src/components/lazy.tsx`). Check the `npx vite build` chunk sizes before and after your change and put both in the PR when the main chunk grows.
- **Add dependencies last.** First ask whether 30 lines of our own code would do. A new package needs a reason, its size, and a check that it tree-shakes. Remove packages nothing imports anymore.
- **Render less.** Select the smallest slice of a Zustand store with a selector, never the whole store. A transcript word must not re-render the schedule, Preview or any list that didn't change. Long lists (transcript, search results, library, Bible) render only what's visible or cap what they keep.
- **Keep work off the UI thread.** Search indexing and the NDI ticker already run in workers (`src/lib/*.worker.ts`). Heavy parsing, imports and model work belong in Rust or a worker, never in a React render or a click handler.
- **Send less over IPC.** Events carry what changed, not the whole state. Don't push frames, big arrays or base64 images per tick when a path or an id would do. Throttle meters and progress to what a person can see.
- **No continuous animation.** Nothing repaints when nothing changed: no looping CSS animations, shimmer, blur on moving layers or `requestAnimationFrame` loops left running. They peg weak integrated GPUs and steal frames from the projector. The one exception is a scrolling alert on the main screen (`alert-layer.tsx`): a timer moves it 30 times a second, about 13% of one core on an i3 where a CSS animation took 18 to 28%. It stops on Blank and leaves nothing behind when it's removed. The operator's pictures of it stay still.
- **Rust stays lean.** No blocking on the async runtime or the main thread (use `spawn_blocking`, or `block_in_place` when the data is borrowed), no cloning big buffers per frame, reuse allocations in hot loops (audio, frames, embeddings). Release builds are what operators run, so measure in release.
- **Files stay light.** Saved formats like `.harkpres` stay small and quick to open. No pretty-printed base64, no duplicated media, no rendering slides to images to avoid real work.
- **Clean up after yourself.** Every listener, timer, worker, object URL, audio stream and video element has an owner that stops it. A start without a matching stop leaks for the whole service.

How to measure:

- Bundle: `npx vite build` prints chunk sizes. Compare against `main`. The build stops when the main window, an output or all of Hark together goes over its limit in `scripts/bundle-limits.ts`.
- Frontend: a Chrome performance trace or the React Profiler on the flow you changed, with transcription events flowing, not on an idle page. Count renders per transcript word.
- Memory: the app logs `[MEM]` lines with RSS every minute (`src-tauri/src/memstats.rs`). Run a long session and check the line stays flat.
- Rust: time the hot path in a release build. A `cargo test` timing in debug means nothing.
- Throttle the CPU in Chrome (4x or 6x) to get closer to the laptops Hark runs on.
