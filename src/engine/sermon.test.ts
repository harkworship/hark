import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Slide } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { sermon, startSermonLoop } from "./sermon"
import { transcription } from "./transcription"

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

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

vi.mock("./notify", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))

beforeEach(() => {
  calls.length = 0
  useSermonSummaryStore.setState({ enabled: false })
  useTranscriptStore.setState({
    isTranscribing: false,
    isStarting: false,
    connectionStatus: "disconnected",
  })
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

  it("does not start again when a start by hand has connected but not replied", async () => {
    const byHand = transcription.start()
    useTranscriptStore.getState().setConnectionStatus("connected")
    sermon.toggle()
    finishStart()
    await byHand

    expect(calls).toEqual(["start_transcription"])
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

describe("sermon.present", () => {
  const words = (slide: Slide | null) =>
    slide?.elements.map((e) => (e.type === "text" ? e.text : "")).join(" ")

  beforeEach(() => {
    useSermonSummaryStore.getState().reset()
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
    useBroadcastStore.getState().setPreview(null)
    useBroadcastStore.getState().clearProgram()
  })

  it("airs on Take the refreshed summary slide that Preview shows", () => {
    const summary = useSermonSummaryStore.getState()
    summary.applyResult("one two", ["first one", "first two"], 2, 1)
    sermon.present()
    // The operator removes the row and cues the deck's second slide from Slides.
    const old = usePresentationStore.getState().items.find((p) => p.id === summary.presentationId)!
    useScheduleStore.setState({ items: [] })
    scheduleActions.cuePresentation(old, 1)
    expect(words(useBroadcastStore.getState().previewSlide)).toBe("first two")

    summary.applyResult("new", ["second one", "second two"], 2, 2)
    sermon.present()
    const shown = useBroadcastStore.getState().previewSlide
    expect(words(shown)).toBe("second two")

    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().programSlide).toEqual(shown)
  })
})
