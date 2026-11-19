import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "./notify"
import { sermon, startSermonLoop } from "./sermon"
import { startTranscriptionEvents, transcription } from "./transcription"

const calls: string[] = []
let finishStart: () => void = () => {}
let finishSummary: (r: { text: string; paragraphs: string[] }) => void = () => {}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    calls.push(cmd)
    if (cmd === "start_transcription") return new Promise<void>((r) => (finishStart = r))
    if (cmd === "summarize_transcript") return new Promise((r) => (finishSummary = r))
    return Promise.resolve()
  },
}))

const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

vi.mock("./notify", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))

/** Pick another mic and let the switch's start land. */
async function switchMic(id: string) {
  useSettingsStore.getState().setAudioDeviceId(id)
  await tick()
  finishStart()
  await tick()
}

beforeEach(async () => {
  // Through the engine, so no run from an earlier test still wants the mic.
  await transcription.stop()
  calls.length = 0
  vi.mocked(notify.error).mockClear()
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

  it("still stops its transcription after the mic was switched", async () => {
    const stopEvents = startTranscriptionEvents()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()

      useSettingsStore.getState().setAudioDeviceId("usb-2")
      await tick()
      finishStart()
      await tick()
      expect(calls).toEqual(["start_transcription", "stop_transcription", "start_transcription"])
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)

      calls.length = 0
      sermon.toggle()
      await tick()
      expect(calls).toEqual(["stop_transcription"])
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    } finally {
      stopEvents()
    }
  })

  it("keeps listening and owning it when the old mic's provider ends after a switch", async () => {
    const stopEvents = startTranscriptionEvents()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()
      const old = transcription.session()

      await switchMic("usb-2")
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      // The usb-1 provider winding down reports its end after usb-2 started.
      handlers.get("stt_ended")!({
        payload: { session: old, data: { error: "socket closed", translation_id: 1 } },
      })

      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(notify.error).not.toHaveBeenCalled()
      calls.length = 0
      sermon.toggle()
      await tick()
      expect(calls).toEqual(["stop_transcription"])
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    } finally {
      stopEvents()
    }
  })

  it("stops its transcription when turned off while a mic switch is starting", async () => {
    const stopEvents = startTranscriptionEvents()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()

      useSettingsStore.getState().setAudioDeviceId("usb-2")
      await tick()
      calls.length = 0
      sermon.toggle()
      finishStart()
      await tick()

      expect(calls).toEqual(["stop_transcription"])
      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    } finally {
      stopEvents()
    }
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

  it("keeps the summary and a reply still on its way across a mic switch", async () => {
    const stopEvents = startTranscriptionEvents()
    const stopLoop = startSermonLoop()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()
      const first = sermon.refresh()
      finishSummary({ text: "part one", paragraphs: ["part one"] })
      await first
      const second = sermon.refresh()

      await switchMic("usb-2")
      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(useSermonSummaryStore.getState().paragraphs).toEqual(["part one"])

      finishSummary({ text: "part two", paragraphs: ["part two"] })
      await second
      expect(useSermonSummaryStore.getState().paragraphs).toEqual(["part two"])
    } finally {
      stopLoop()
      stopEvents()
    }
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
