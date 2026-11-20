import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "./notify"
import { sermon, startSermonLoop } from "./sermon"
import { transcription } from "./transcription"

const calls: string[] = []
let stopFails: string | null = null
let holdStop = false
let failStop: () => void = () => {}
let finishStart: () => void = () => {}
let refuseStart: () => void = () => {}
let finishSummary: (r: { text: string; paragraphs: string[] }) => void = () => {}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    calls.push(cmd)
    if (cmd === "start_transcription")
      return new Promise<void>((r, j) => {
        finishStart = r
        refuseStart = () => j("Microphone is busy")
      })
    if (cmd === "summarize_transcript") return new Promise((r) => (finishSummary = r))
    if (cmd === "stop_transcription" && holdStop)
      return new Promise((_, reject) => (failStop = () => reject("IPC bridge closed")))
    if (cmd === "stop_transcription" && stopFails) return Promise.reject(stopFails)
    return Promise.resolve()
  },
}))

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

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

  it("leaves a start the operator began running when Sermon goes on and off", async () => {
    const byHand = transcription.start()
    sermon.toggle()
    sermon.toggle()
    finishStart()
    await byHand

    expect(calls).toEqual(["start_transcription"])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("leaves a transcription restarted by hand running when Sermon goes off", async () => {
    sermon.toggle()
    finishStart()
    await tick()
    await transcription.stop()
    const again = transcription.start()
    finishStart()
    await again
    calls.length = 0

    sermon.toggle()
    expect(calls).toEqual([])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })
})

describe("sermon.toggle after a failed stop", () => {
  it("stays off and says the stop failed again instead of turning on", async () => {
    stopFails = "IPC bridge closed"
    await transcription.stop()
    stopFails = null
    expect(transcription.unconfirmed()).toBe(true)
    vi.mocked(notify.error).mockClear()
    calls.length = 0

    sermon.toggle()
    await tick()
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
    expect(calls).not.toContain("start_transcription")
    expect(notify.error).toHaveBeenCalledWith("Hark couldn't stop listening", {
      detail: "IPC bridge closed",
      id: "stop-failed",
    })

    // Once a stop goes through, Sermon starts listening.
    await transcription.stop()
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    expect(calls).toContain("start_transcription")
    sermon.toggle()
    finishStart()
    await tick()
  })
})

describe("sermon.toggle while a stop is out", () => {
  it("turns back off when the stop it waited on fails and its start never goes out", async () => {
    const byHand = transcription.start()
    finishStart()
    await byHand
    holdStop = true
    const stop = transcription.stop()
    holdStop = false
    calls.length = 0

    // Sermon is clicked while the stop is still out, and then the stop fails.
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    failStop()
    await stop
    await tick()

    expect(calls).not.toContain("start_transcription")
    expect(useSermonSummaryStore.getState().enabled).toBe(false)

    // Once a stop goes through, Sermon starts listening and owns that session.
    await transcription.stop()
    sermon.toggle()
    expect(calls).toContain("start_transcription")
    finishStart()
    await tick()
    calls.length = 0
    sermon.toggle()
    expect(calls).toEqual(["stop_transcription"])
    await tick()
  })
})

describe("sermon.toggle when the backend refuses its start", () => {
  it("turns back off, and the next click starts listening again", async () => {
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    refuseStart()
    await tick()

    expect(useTranscriptStore.getState().connectionStatus).toBe("error")
    expect(useSermonSummaryStore.getState().enabled).toBe(false)

    calls.length = 0
    sermon.toggle()
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    expect(calls).toEqual(["start_transcription"])
    finishStart()
    await tick()
    sermon.toggle()
    await tick()
  })

})

describe("sermon.toggle when another stop comes in while its start is out", () => {
  it("stays on when its start went out and a stop from the island then fails", async () => {
    for (const startEnds of ["ok", "refused"] as const) {
      sermon.toggle()
      expect(calls).toContain("start_transcription")
      // The operator stops listening from the island before the start replies, and that stop fails.
      stopFails = "IPC bridge closed"
      await transcription.stop()
      stopFails = null
      if (startEnds === "ok") finishStart()
      else refuseStart()
      await tick()
      // Sermon's own start went out, so the failed stop is the island's to report.
      expect(useSermonSummaryStore.getState().enabled).toBe(true)

      await transcription.stop()
      sermon.toggle()
      calls.length = 0
    }
  })

  it("stays on when a newer stop that goes through drops the start it waited behind", async () => {
    const byHand = transcription.start()
    finishStart()
    await byHand
    holdStop = true
    const first = transcription.stop()
    holdStop = false
    calls.length = 0

    // Sermon is clicked while that stop is out, then the operator stops again from the island.
    sermon.toggle()
    await transcription.stop()
    failStop()
    await first
    await tick()

    // Nothing failed to stop, so Sermon stays on, as it does after any stop by hand.
    expect(transcription.unconfirmed()).toBe(false)
    expect(calls).not.toContain("start_transcription")
    expect(useSermonSummaryStore.getState().enabled).toBe(true)
    sermon.toggle()
  })
})

describe("sermon.refresh", () => {
  beforeEach(() => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    useSermonSummaryStore.getState().reset()
  })

  it("keeps a summary that comes back after transcription stopped", async () => {
    const pending = sermon.refresh()
    await transcription.stop()
    finishSummary({ text: "sermon", paragraphs: ["sermon"] })
    await pending

    expect(useSermonSummaryStore.getState()).toMatchObject({
      paragraphs: ["sermon"],
      status: "idle",
    })
  })

  it("drops a summary that comes back after a new transcription started", async () => {
    const stopLoop = startSermonLoop()
    const pending = sermon.refresh()
    await transcription.stop()
    const again = transcription.start()
    finishStart()
    await again
    finishSummary({ text: "old sermon", paragraphs: ["old sermon"] })
    await pending
    stopLoop()

    expect(useSermonSummaryStore.getState()).toMatchObject({
      paragraphs: [],
      lastUpdatedAt: null,
      status: "idle",
    })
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
