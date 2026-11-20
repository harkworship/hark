import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Slide } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { programShows, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "./notify"
import { startMicWatch } from "./mic"
import { sermon, startSermonLoop } from "./sermon"
import { startTranscriptionEvents, transcription } from "./transcription"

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

const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

vi.mock("./notify", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))

/**
 * The app's backend events and its mic watch, which restarts listening when
 * the mic changes. Both run for the whole session in the app.
 */
function startEvents(): () => void {
  const events = startTranscriptionEvents()
  const watch = startMicWatch()
  return () => {
    watch()
    events()
  }
}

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

  it("still stops its transcription after the mic was switched", async () => {
    const stopEvents = startEvents()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()
      calls.length = 0
      calls.push("start_transcription")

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
    const stopEvents = startEvents()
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
    const stopEvents = startEvents()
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

  it("keeps the summary and a reply still on its way across a mic switch", async () => {
    const stopEvents = startEvents()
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

  it("keeps Program black when the live summary is refreshed under Black", () => {
    const summary = useSermonSummaryStore.getState()
    summary.applyResult("one two", ["first one", "first two"], 2, 1)
    sermon.present()
    const row = useScheduleStore.getState().items[0]
    scheduleActions.takeItem(row.id)
    scheduleActions.selectSlide(1)
    useBroadcastStore.getState().toggleBlack()

    summary.applyResult("new", ["second one", "second two"], 2, 2)
    sermon.present()
    const bs = useBroadcastStore.getState()
    expect(bs.programSlide).toBeNull()
    expect(bs.program).toBeNull()

    // B brings back the updated slide with its on-air mark.
    bs.toggleBlack()
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const after = useBroadcastStore.getState()
    expect(words(after.programSlide)).toBe("second two")
    expect(programShows(after, liveItem, liveSlideIndex)).toBe(true)
  })

  it("keeps Program clear and clamps the live cursor when a shorter summary arrives", () => {
    const summary = useSermonSummaryStore.getState()
    summary.applyResult("one two three", ["first one", "first two", "first three"], 3, 1)
    sermon.present()
    const row = useScheduleStore.getState().items[0]
    scheduleActions.takeItem(row.id)
    scheduleActions.selectSlide(2)
    useBroadcastStore.getState().clearProgram()

    summary.applyResult("new", ["second one", "second two"], 2, 2)
    sermon.present()

    expect(useBroadcastStore.getState().programSlide).toBeNull()
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    expect(liveItem?.id).toBe(row.id)
    expect(liveSlideIndex).toBe(1)
  })

  it("airs the updated summary on Take after it was refreshed under Black", () => {
    const summary = useSermonSummaryStore.getState()
    summary.applyResult("one two", ["first one", "first two"], 2, 1)
    sermon.present()
    const row = useScheduleStore.getState().items[0]
    scheduleActions.takeItem(row.id)
    useBroadcastStore.getState().toggleBlack()

    summary.applyResult("new", ["second one", "second two"], 2, 2)
    sermon.present()
    expect(useBroadcastStore.getState().programSlide).toBeNull()

    scheduleActions.takeItem(row.id)
    expect(words(useBroadcastStore.getState().programSlide)).toBe("second one")
  })
})
