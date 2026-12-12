# Pull requests

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

Never open a PR, push, or merge unless the developer asks. Ask before every merge, even with green checks. A PR without evidence isn't ready for review.

## Branch and commits

- Branch from `origin/main`. One request or phase is one branch and one PR.
- Commit titles are plain sentences that say what changed for the operator, like the existing log: "Lock NDI settings until every start and stop has replied".
- Don't commit plans, screenshots, videos, review notes or scratch files to the code branch.

## Evidence

Every PR shows that the change works. Pick what fits, and when in doubt, include more.

| Change                                                       | Evidence                                                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Anything visible                                             | Before and after screenshots, Light and Booth, at 1440x900 and at a small size (1280x720 or 1366x768) |
| Motion, timing, transitions, drag, a flow over several steps | A short video (MP4, under 30 s, under 10 MB). A GIF is fine for a few seconds                         |
| Something that reaches the room                              | A capture of the output window or stage display, not just Preview                                     |
| A bug fix                                                    | The failing test that now passes, and a before/after capture if the bug was visible                   |
| A race or lifecycle fix                                      | The test, plus a video or log of the real flow if you could run it                                    |
| Performance                                                  | Numbers before and after: chunk sizes, render counts, timings, `[MEM]` lines                          |
| Rust or backend only                                         | Test output and a short transcript of a real run                                                      |

How to capture:

- Run the frontend with `npx vite --port <port> --strictPort` and drive it from Playwright in headless Chrome with the fake Tauri bridge (see [Running it](running.md)). Use `page.screenshot()` for stills. For video, use Playwright's `record_video_dir` on the context, then convert with `ffmpeg -i in.webm -c:v libx264 -pix_fmt yuv420p -an out.mp4`.
- Set Booth through the app's own theme setting, not by editing the DOM, so the capture shows what an operator sees.
- For "before", build or run `origin/main` in a separate worktree. Don't fake it by reverting files in your branch.
- Use realistic content: a real hymn, a long verse range, a full schedule. An empty app proves little.
- Never capture the developer's screen or a machine they're using. Capture only the Hark window.

How to attach (the repo is private, so links only render for people with access):

1. Put the files on the `pr-assets` branch, in a folder named after your branch. Use a separate worktree so your code branch never sees them:
   ```bash
   git fetch origin pr-assets || true
   git worktree add ../hark-pr-assets pr-assets 2>/dev/null \
     || git worktree add --orphan -b pr-assets ../hark-pr-assets
   mkdir -p ../hark-pr-assets/<branch> && cp /tmp/<branch>-shots/* ../hark-pr-assets/<branch>/
   git -C ../hark-pr-assets add <branch> && git -C ../hark-pr-assets commit -m "Evidence for <branch>"
   git -C ../hark-pr-assets push origin pr-assets
   git worktree remove ../hark-pr-assets
   ```
2. Link images inline so they render: `![Booth, after](https://github.com/hijacker-mills/hark/blob/pr-assets/<branch>/booth-after.png?raw=true)`. Link videos the same way. GitHub shows them as a link, so add a still frame next to each one.
3. Put before and after side by side in a table so the reviewer can compare at a glance.

## Opening it

1. Check `git status` and `git diff origin/main...` hold only your change, then push the branch.
2. Write the body to a file and run `gh pr create --base main --head <branch> --title "<plain sentence>" --body-file <file>`.
3. Read the PR back with `gh pr view` and check that every image renders.

The body follows this shape. Leave out a heading that has nothing under it.

```markdown
<The problem in a sentence or two, as the operator sees it.>

<How you fixed it, in a short paragraph. Name the files that matter.>

## Evidence

| Before                | After                |
| --------------------- | -------------------- |
| ![Light, before](...) | ![Light, after](...) |
| ![Booth, before](...) | ![Booth, after](...) |

Video: <link> (what it shows, in one line)

## Checked

- `bun run typecheck`, `npx eslint`, `npx vitest run` (N passed), `cargo clippy -p ...`
- <The real flows you ran and on what. Say what you couldn't run, for example "not tried with a real mic".>
- Cost: <main chunk size change, memory or timing, or "no measurable change">

## Left out on purpose

- <Anything you chose not to do, and why.>
```

End the body with the line the harness gives for attribution.
