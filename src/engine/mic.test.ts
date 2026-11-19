import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useDetectionStore } from "@/stores/detection-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { DetectionResult } from "@/types"
import { isRunning } from "@/lib/sermon-timer"
import { startDetectionEvents } from "./detection"
import { island } from "./island"
import { micTest, startMicWatch, useMicTest } from "./mic"
import { startSermonLoop } from "./sermon"
import { sermonTimer } from "./sermon-timer"
import { transcription } from "./transcription"

const calls: Array<[string, Record<string, unknown> | undefined]> = []
const handlers = new Map<string, (e: { payload: unknown }) => void>()
/** Commands that wait until the test lets them finish. */
const held = new Map<string, () => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args])
    if (held.has(cmd)) return new Promise<void>((r) => held.set(cmd, r))
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

vi.mock("./notify", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))

const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const sent = (cmd: string) => calls.filter(([c]) => c === cmd)

function emit(event: string, data: unknown) {
  handlers.get(event)!({ payload: { session: transcription.session(), data } })
}

const john316: DetectionResult = {
  verse_ref: "John 3:16",
  verse_text: "For God so loved the world",
  book_name: "John",
  book_number: 43,
  chapter: 3,
  verse: 16,
  confidence: 0.97,
  source: "direct",
  auto_queued: true,
  transcript_snippet: "",
  is_chapter_only: false,
}

const segment = (text: string) => ({
  id: text,
  text,
  is_final: true,
  confidence: 1,
  words: [],
  timestamp: 0,
})

let cleanups: Array<() => void> = []

beforeEach(async () => {
  calls.length = 0
  held.clear()
  // Leave whatever the last test was listening for.
  await transcription.stop()
  calls.length = 0
  island.reset()
  useMicTest.setState({ open: false, ownsListening: false, from: 0 })
  useTranscriptStore.setState({
    segments: [],
    currentPartial: "",
    isTranscribing: false,
    connectionStatus: "disconnected",
  })
  useDetectionStore.setState({ detections: [] })
  useScheduleStore.setState({ items: [] })
  useSermonSummaryStore.setState({ enabled: false })
  useSettingsDialogStore.setState({ isOpen: true, activeSection: "audio" })
  useSettingsStore.setState({
    autoTake: true,
    addHeardToSchedule: true,
    saveTranscripts: true,
    audioDeviceId: "mic-1",
    gain: 1,
  })
})

afterEach(() => {
  for (const off of cleanups) off()
  cleanups = []
})

describe("Test mic", () => {
  it("only shows words: nothing heard goes live, joins the schedule or starts the clock", async () => {
    cleanups.push(startDetectionEvents())
    await micTest.start()

    expect(sent("start_transcription")[0]?.[1]).toMatchObject({ logTranscripts: false })
    expect(transcription.testOnly()).toBe(true)
    expect(island.get().serviceStart).toBe(0)

    emit("verse_detections", [john316])
    emit("reading_mode_verse", {
      book_number: 43,
      book_name: "John",
      chapter: 3,
      verse: 17,
      verse_text: "",
    })
    await tick()

    expect(useDetectionStore.getState().detections).toEqual([])
    expect(sent("get_verse")).toEqual([])
    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("leaves the sermon summary alone", async () => {
    useSermonSummaryStore.setState({ enabled: true, summaryText: "earlier summary" })
    cleanups.push(startSermonLoop())
    await micTest.start()
    expect(useSermonSummaryStore.getState().summaryText).toBe("earlier summary")
  })

  it("stops listening and drops its words when it ends", async () => {
    useTranscriptStore.setState({ segments: [segment("before")] })
    await micTest.start()
    useTranscriptStore.getState().addSegment(segment("testing one two"))

    await micTest.stop()

    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().segments.map((s) => s.text)).toEqual(["before"])
  })

  it("only shows words when Hark was already listening, and keeps it listening", async () => {
    await transcription.start()
    calls.length = 0
    cleanups.push(startDetectionEvents())

    await micTest.start()
    expect(sent("start_transcription")).toEqual([])
    emit("verse_detections", [john316])
    expect(useDetectionStore.getState().detections).toHaveLength(1)

    await micTest.stop()
    expect(sent("stop_transcription")).toEqual([])
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })

  it("gives way to listening for the service, which the test then leaves running", async () => {
    await micTest.start()
    await transcription.start()

    expect(sent("stop_transcription")).toHaveLength(1)
    expect(sent("start_transcription").at(-1)?.[1]).toMatchObject({ logTranscripts: true })
    expect(transcription.testOnly()).toBe(false)
    expect(island.get().serviceStart).toBeGreaterThan(0)

    await micTest.stop()
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
  })
})

describe("mic watch", () => {
  it("sends the saved mic boost before it opens the mic", () => {
    useSettingsStore.setState({ gain: 1.7 })
    cleanups.push(startMicWatch())

    const names = calls.map(([c]) => c)
    expect(calls[0]).toEqual(["set_mic_gain", { gain: 1.7 }])
    expect(names.indexOf("set_mic_gain")).toBeLessThan(names.indexOf("start_mic_check"))
  })

  it("keeps listening off when Settings closes while a mic change restarts the test", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    expect(sent("start_transcription")).toHaveLength(1)

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    useSettingsDialogStore.setState({ isOpen: false })
    held.get("stop_transcription")!()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })

  it("restarts the test on the new mic, still as a test", async () => {
    cleanups.push(startMicWatch())
    await micTest.start()
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()

    expect(sent("start_transcription")).toHaveLength(2)
    expect(sent("start_transcription")[1]?.[1]).toMatchObject({
      deviceId: "mic-2",
      logTranscripts: false,
    })
    expect(transcription.testOnly()).toBe(true)
  })

  it("keeps the sermon timer counting while a mic change restarts listening", async () => {
    sermonTimer.reset()
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.setState({ enabled: true })
    cleanups.push(startSermonLoop(), startMicWatch())
    await transcription.start()
    useTranscriptStore.setState({ connectionStatus: "connected" })
    expect(isRunning(sermonTimer.get())).toBe(true)

    // The old session has stopped and the new one is still starting.
    held.set("start_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    await tick()
    expect(sent("stop_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
    // Not the operator's stop, so the count carries on through the gap.
    expect(isRunning(sermonTimer.get())).toBe(true)
  })

  it("does not start listening again when the operator stops it during a mic change", async () => {
    cleanups.push(startMicWatch())
    await transcription.start()

    held.set("stop_transcription", () => {})
    useSettingsStore.setState({ audioDeviceId: "mic-2" })
    const firstStop = held.get("stop_transcription")!
    held.delete("stop_transcription")
    await transcription.stop()
    firstStop()
    await tick()

    expect(sent("start_transcription")).toHaveLength(1)
    expect(useTranscriptStore.getState().isTranscribing).toBe(false)
  })
})
