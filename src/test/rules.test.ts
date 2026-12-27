import { globSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"

/**
 * Rules from AGENTS.md that neither the types nor the linter can see, read off
 * the source. Each list is short on purpose. Adding a file to one is a choice
 * somebody makes and somebody else can see in the pull request.
 */
const files = globSync([
  "src/**/*.{ts,tsx,css}",
  "scripts/**/*.ts",
  "relay/{src,test}/**/*.ts",
]).map((path) => [path.replaceAll("\\", "/"), readFileSync(path, "utf8")] as const)
const code = files
  .filter(([path]) => /^src\/(?!test\/)/.test(path) && !/\.test\.tsx?$/.test(path))
  .map(([path, text]) => [path.replace("src/", ""), text] as const)

const filesWith = (what: RegExp) =>
  code
    .filter(([, text]) => what.test(text))
    .map(([path]) => path)
    .sort()

it("reads the source", () => {
  expect(code.length).toBeGreaterThan(300)
  expect(files.length).toBeGreaterThan(code.length)
})

it("has one way to send the room a frame, and one to open its screen", () => {
  expect(filesWith(/"set_live_output"/)).toEqual(["stores/broadcast/output.ts"])
  expect(filesWith(/"show_live_output"/)).toEqual(["lib/screens.ts"])
})

it("changes what's on screen only from these files", () => {
  const changes =
    /\bsetProgram(?:Media)?\b|\.startCountdown\(|getState\(\)\.take\(\)|useBroadcastStore\.setState\(/
  expect(
    filesWith(changes),
    "Go through scheduleActions, which keeps to Preview, Show and Blank. If nothing there fits, " +
      "trace the new way through the take path and add its file here.",
  ).toEqual([
    "components/controls/countdown-dialog.tsx",
    "components/panels/slide-strip/staged-media.tsx",
    "components/studio/theme/actions/files.ts",
    "engine/countdown.ts",
    "engine/deck-render.ts",
    "engine/program-video.ts",
    "stores/broadcast/program.ts",
    "stores/broadcast/state.ts",
    "stores/broadcast/theme-file.ts",
    "stores/schedule/cue.ts",
    "stores/schedule/follow-deck.ts",
    "stores/schedule/follow-words.ts",
    "stores/schedule/take.ts",
  ])
})

it("asks for something to go on screen only from these files", () => {
  const asks =
    /\b(?:scheduleActions|bibleActions)\.(?:commitLive|take\w*|show\w*|live\w+|selectSlide|nextSlide|prevSlide|firstSlide|lastSlide|nextItem|prevItem)\b|\btakePreview\(/
  expect(
    filesWith(asks),
    "Nothing reaches the room by accident. Say in the pull request what the operator presses to " +
      "get here, and what happens while Blank is on, then add the file.",
  ).toEqual([
    "components/panels/deck-list.tsx",
    "components/panels/media-tab.tsx",
    "components/panels/preview-panel.tsx",
    "components/panels/schedule-panel.tsx",
    "components/panels/slide-strip/half.tsx",
    "components/panels/slide-strip/parts.ts",
    "components/panels/songs-tab.tsx",
    "engine/detection.ts",
    "engine/heard-today.ts",
    "engine/key-steps.ts",
    "engine/keymap.ts",
    "engine/program-video.ts",
    "engine/remote/commands.ts",
    "search/bible.ts",
    "stores/schedule/actions.ts",
    "stores/schedule/take.ts",
  ])
})

it("uses red only for what the room can see", () => {
  const red =
    /\b(?:bg|text|border(?:-[a-z])?|(?:inset-)?(?:ring|shadow)|fill|stroke|outline|from|via|to|decoration|accent|caret|divide)-(?:live\b(?!-)|red-\d)|--color-live\b|#ff3b30/i
  expect(
    filesWith(red),
    "Red means on air and nothing else. A warning is amber, and deleting is a plain button.",
  ).toEqual([
    "components/broadcast/screens-parts.tsx",
    "components/broadcast/stage-display-view.tsx",
    "components/broadcast/stage-layout.tsx",
    "components/panels/live-media-bar.tsx",
    "components/panels/media-items.tsx",
    "components/panels/program-panel.tsx",
    "components/panels/slide-strip/half.tsx",
    "components/panels/songs-tab.tsx",
    "components/sermon/summary-piece/point-row.tsx",
    "components/shell/island/air.tsx",
    "components/studio/shell/top-bar.tsx",
    "components/ui/badge.tsx",
    "components/ui/monitor.tsx",
    "index.css",
  ])
})

it("lets nothing merge without every check", () => {
  const [, jobs] = readFileSync(".github/workflows/checks.yml", "utf8").split(/^jobs:$/m)
  const names = [...jobs!.matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name)
  const waitsFor = [...jobs!.split(/^ {2}safe:$/m)[1]!.matchAll(/^ {6}- ([\w-]+)$/gm)]
  expect([...waitsFor.map(([, name]) => name), "safe"].sort()).toEqual(names.sort())
})

it("says why wherever a lint rule is switched off", () => {
  const silent = files.flatMap(([path, text]) =>
    text
      .split("\n")
      .filter(
        (line) => /^\s*(?:\/\/|\/\*|\{\/\*)\s*eslint-disable/.test(line) && !/ -- \S/.test(line),
      )
      .map((line) => `${path}: ${line.trim()}`),
  )
  expect(silent).toEqual([])
})
