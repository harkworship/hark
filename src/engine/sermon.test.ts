import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { sermon } from "./sermon"
import { transcription } from "./transcription"

const calls: string[] = []
let finishStart: () => void = () => {}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    calls.push(cmd)
    if (cmd === "start_transcription") return new Promise<void>((r) => (finishStart = r))
    return Promise.resolve()
  },
}))

vi.mock("./notify", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))

beforeEach(() => {
  calls.length = 0
  useSermonSummaryStore.setState({ enabled: false })
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
})

describe("sermon.toggle", () => {
  it("stops a transcription it started even while that start is still connecting", async () => {
    sermon.toggle()
    expect(calls).toEqual(["start_transcription"])

    sermon.toggle()
    finishStart()
    await new Promise<void>((r) => setTimeout(r, 0))

    expect(calls).toContain("stop_transcription")
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })
})

describe("transcription.start", () => {
  it("ignores a second start while the first is connecting", async () => {
    const first = transcription.start()
    void transcription.start()
    expect(calls.filter((c) => c === "start_transcription")).toHaveLength(1)
    finishStart()
    await first
  })
})
