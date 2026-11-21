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
vi.mock("./file-drop", () => ({
  startFileDropGuard: () => {
    guardStarted()
    return guardOff
  },
}))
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
vi.mock("@/hooks/use-presentations", () => ({ refreshRenderedDeck: () => {} }))
vi.mock("./notify", () => ({ notify: {} }))

const detectionOff = vi.fn()
const guardStarted = vi.fn()
const guardOff = vi.fn()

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

  it("guards the window against stray file drops, and stops guarding with the rest", () => {
    guardStarted.mockClear()
    guardOff.mockClear()
    const stop = startEngine(vi.fn())

    expect(guardStarted).toHaveBeenCalledTimes(1)
    stop()
    expect(guardOff).toHaveBeenCalledTimes(1)
  })
})
