import { describe, expect, it, vi } from "vitest"

vi.mock("./transcription", () => ({
  transcription: { onSupersededStart: () => () => {} },
  startTranscriptionEvents: () => {
    throw new Error("no listener")
  },
}))
vi.mock("@/desks/store", () => ({ startDeskSaving: () => () => {} }))
vi.mock("./songs", () => ({ startSongs: () => () => {} }))
vi.mock("./detection", () => ({ startDetectionEvents: () => detectionOff }))
vi.mock("./sermon", () => ({ sermon: {}, startSermonLoop: () => () => {} }))
vi.mock("./keymap", () => ({ startKeymap: () => () => {} }))
vi.mock("./remote", () => ({ startRemote: () => () => {} }))
vi.mock("./outputs", () => ({ outputs: {}, startOutputEvents: () => () => {} }))
vi.mock("./screen-watch", () => ({ startScreenWatch: () => () => {} }))
vi.mock("./countdown", () => ({ startCountdownWatch: () => () => {} }))
vi.mock("./program-video", () => ({ startProgramVideo: () => () => {} }))
vi.mock("./tauri", () => ({
  on: () => () => {},
  reportListenFailures: (_: unknown, run: () => unknown) => run(),
  all: (fns: (() => void)[]) => () => fns.forEach((f) => f()),
}))
vi.mock("./deck-render", () => ({ refreshRenderedDeck: () => {} }))
vi.mock("./heard-shown", () => ({ startHeardShown: () => () => {} }))
vi.mock("./unhandled", () => ({ startUnhandledWatch: () => () => {} }))
vi.mock("./notify", () => ({ notify: { error: vi.fn(), clear: vi.fn() } }))

const detectionOff = vi.fn()

import { startEngine } from "./index"

describe("startEngine", () => {
  it("reports a part that throws and still starts the rest", () => {
    const failed = vi.fn()
    const stop = startEngine(failed)

    expect(failed).toHaveBeenCalledTimes(1)
    expect(failed).toHaveBeenCalledWith("transcription", expect.any(Error))
    stop()
    expect(detectionOff).toHaveBeenCalledTimes(1)
  })
})
