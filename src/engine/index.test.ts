import { describe, expect, it, vi } from "vitest"

/** Every part that was started, and a start for each that says so. */
const { started, part } = vi.hoisted(() => {
  const started: string[] = []
  return { started, part: (name: string) => () => (started.push(name), () => {}) }
})

vi.mock("./transcription", () => ({
  transcription: { onSupersededStart: () => () => {} },
  startTranscriptionEvents: () => {
    throw new Error("no listener")
  },
}))
vi.mock("@/desks/store", () => ({ startDeskSaving: part("desks") }))
vi.mock("@/stores/schedule-store", () => ({
  startDeckFollow: part("live deck"),
  startSongFollow: part("live hymn"),
  startPassageFollow: part("cued passage"),
}))
vi.mock("./songs", () => ({ startSongs: part("songs") }))
vi.mock("./book-names", () => ({ startBookNames: part("book names") }))
vi.mock("./mic", () => ({ startMicWatch: part("mic") }))
vi.mock("./cloud", () => ({ startCloud: part("cloud") }))
vi.mock("./summary-deck", () => ({ startSummaryDeck: part("summary deck") }))
vi.mock("./sermon-timer", () => ({ sermonTimer: {} }))
vi.mock("./detection", () => ({ startDetectionEvents: () => detectionOff }))
vi.mock("./sermon", () => ({ sermon: {}, startSermonLoop: part("sermon") }))
vi.mock("./keymap", () => ({ startKeymap: part("keys") }))
vi.mock("./press-after-drag", () => ({ startPressAfterDrag: part("presses after a drag") }))
vi.mock("./remote", () => ({ startRemote: part("remote") }))
vi.mock("./outputs", () => ({ outputs: {}, startOutputEvents: part("outputs") }))
vi.mock("./screen-watch", () => ({ startScreenWatch: part("lost screens") }))
vi.mock("./countdown", () => ({ startCountdownWatch: part("countdown") }))
vi.mock("./program-video", () => ({ startProgramVideo: part("program video") }))
vi.mock("./sound-background", () => ({ startSoundBackground: part("sound background") }))
vi.mock("./tauri", () => ({
  on: (event: string) => part(event)(),
  reportListenFailures: (_: unknown, run: () => unknown) => run(),
  all: (fns: (() => void)[]) => () => fns.forEach((f) => f()),
}))
vi.mock("./deck-render", () => ({ refreshRenderedDeck: () => {} }))
vi.mock("./heard-shown", () => ({ startHeardShown: part("heard list") }))
vi.mock("./unhandled", () => ({ startUnhandledWatch: part("failure watch") }))
vi.mock("./notify", () => ({ notify: { error: vi.fn(), clear: vi.fn() } }))

const detectionOff = vi.fn()

import { startEngine } from "./index"

describe("startEngine", () => {
  it("reports a part that throws and still starts the rest", () => {
    const failed = vi.fn()
    const stop = startEngine(failed)

    expect(failed).toHaveBeenCalledTimes(1)
    expect(failed).toHaveBeenCalledWith("transcription", expect.any(Error))
    // A part left out does nothing all service, and nothing else says so.
    expect(started.sort()).toEqual([
      "book names",
      "cloud",
      "countdown",
      "cued passage",
      "desks",
      "failure watch",
      "heard list",
      "keys",
      "live deck",
      "live hymn",
      "lost screens",
      "mic",
      "outputs",
      "pptx-changed",
      "presses after a drag",
      "program video",
      "remote",
      "sermon",
      "songs",
      "sound background",
      "summary deck",
    ])
    stop()
    expect(detectionOff).toHaveBeenCalledTimes(1)
  })
})
