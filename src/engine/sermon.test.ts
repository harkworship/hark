import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Slide } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  programShows,
  scheduleActions,
  startDeckFollow,
  useScheduleStore,
} from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { island } from "./island"
import { notify } from "./notify"
import { startMicWatch } from "./mic"
import { sermon, startSermonLoop } from "./sermon"
import { sermonTimer } from "./sermon-timer"
import { startTranscriptionEvents, transcription } from "./transcription"

const { saveDialog, writeTextFile } = vi.hoisted(() => ({
  saveDialog: vi.fn<(o: unknown) => Promise<string | null>>(),
  writeTextFile: vi.fn<(path: string, text: string) => Promise<void>>(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveDialog }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile }))

const calls: string[] = []
const summaryArgs: Record<string, unknown>[] = []
let stopFails: string | null = null
let holdStop = false
let failStop: () => void = () => {}
let passStop: () => void = () => {}
let finishStart: () => void = () => {}
let refuseStart: () => void = () => {}
let finishSummary: (r: { text: string; paragraphs: string[] }) => void = () => {}
let failSummary: (e: Error) => void = () => {}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push(cmd)
    if (cmd === "summarize_transcript") summaryArgs.push(args!)
    if (cmd === "start_transcription")
      return new Promise<void>((r, j) => {
        finishStart = r
        refuseStart = () => j("Microphone is busy")
      })
    if (cmd === "summarize_transcript")
      return new Promise((resolve, reject) => {
        finishSummary = resolve
        failSummary = reject
      })
    if (cmd === "stop_transcription" && holdStop)
      return new Promise<void>((resolve, reject) => {
        failStop = () => reject("IPC bridge closed")
        passStop = resolve
      })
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

// Calls are recorded and still reach the island, so its queue is real.
vi.mock("./notify", async (importOriginal) => {
  const { notify } = await importOriginal<typeof import("./notify")>()
  return {
    notify: {
      error: vi.fn(notify.error),
      info: vi.fn(notify.info),
      success: vi.fn(notify.success),
      warn: vi.fn(notify.warn),
      clear: vi.fn(notify.clear),
    },
  }
})

// Listening again within ten minutes carries on the same sermon. `later()`
// lets more than that pass, so the next start is a new one.
const realNow = performance.now.bind(performance)
const realDate = Date.now.bind(Date)
let skipped = 0
vi.spyOn(performance, "now").mockImplementation(() => realNow() + skipped)
vi.spyOn(Date, "now").mockImplementation(() => realDate() + skipped)
const later = () => void (skipped += RESUME_WITHIN_MS + 1)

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

describe("sermon.toggle when its start is refused after a sermon ended", () => {
  it("leaves that sermon as it was, so the next mic start by hand carries it on", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    // The mic on by hand with Sermon off, through the worship, then stopped.
    const byHand = transcription.start()
    finishStart()
    await byHand
    useTranscriptStore.getState().addSegment({ text: "worship before the sermon" } as never)
    const { generation } = useSermonSummaryStore.getState()
    await transcription.stop()
    expect(useSermonSummaryStore.getState().wordsAtStop).not.toBeNull()

    // Sermon on tries the mic and the backend turns it down.
    sermon.toggle()
    refuseStart()
    await tick()
    expect(useSermonSummaryStore.getState().enabled).toBe(false)
    expect(useSermonSummaryStore.getState().generation).toBe(generation)
    expect(useSermonSummaryStore.getState().wordsAtStop).not.toBeNull()

    // Nothing began and nothing ended, so a mic start by hand within ten
    // minutes carries the same sermon on, as it would have without the click.
    const again = transcription.start()
    finishStart()
    await again
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, wordsAtStop: null })

    await transcription.stop()
    stop()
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
    useTranscriptStore.setState({ segments: [{ text: "grace" }] as never })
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

  it("lets an edit made while a rewrite was out win over its reply", async () => {
    useSermonSummaryStore.getState().applyResult("one", ["one"], 0, 1)
    const pending = sermon.refresh()
    useSermonSummaryStore.getState().editPoint(0, "one", "One, mine")
    finishSummary({ text: "rewrite", paragraphs: ["rewrite"] })
    await pending

    expect(useSermonSummaryStore.getState()).toMatchObject({
      paragraphs: ["One, mine"],
      status: "idle",
    })
  })

  it("asks the model to keep the operator's points and leave out the dropped ones", async () => {
    const store = () => useSermonSummaryStore.getState()
    store().applyResult("one\n\ntwo", ["one", "two"], 0, 1)
    store().editPoint(0, "one", "One, mine")
    store().dropPoint(1, "two")
    const pending = sermon.refresh()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await pending

    expect(summaryArgs.at(-1)).toMatchObject({
      priorSummary: "One, mine",
      keep: ["One, mine"],
      leaveOut: ["two"],
    })
  })

  it("sends the model only this sermon's transcript", async () => {
    const stopLoop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, segments: [] })
    useTranscriptStore.getState().addSegment({ text: "first sermon" } as never)
    useTranscriptStore.setState({ isTranscribing: false })
    later()
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.getState().addSegment({ text: "second sermon" } as never)
    const pending = sermon.refresh()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await pending
    useTranscriptStore.setState({ isTranscribing: false })
    stopLoop()

    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "second sermon" })
  })

  it("keeps the summary and a reply still on its way across a mic switch", async () => {
    const stopEvents = startEvents()
    const stopLoop = startSermonLoop()
    try {
      useSettingsStore.setState({ audioDeviceId: "usb-1" })
      sermon.toggle()
      finishStart()
      await tick()
      // The sermon began at the start, so it needs words of its own.
      useTranscriptStore.getState().addSegment({ text: "grace" } as never)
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
    later()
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

describe("sermon.exportSummary", () => {
  beforeEach(() => {
    vi.mocked(notify.info).mockClear()
    vi.mocked(notify.error).mockClear()
    saveDialog.mockReset()
    writeTextFile.mockReset().mockResolvedValue(undefined)
    useSermonSummaryStore.getState().reset()
    useTranscriptStore.setState({ segments: [] })
  })

  it("says there is nothing to save before the first points", async () => {
    expect(await sermon.exportSummary()).toBe(false)
    expect(saveDialog).not.toHaveBeenCalled()
    expect(notify.info).toHaveBeenCalledWith("No summary to save yet")
  })

  it("writes Markdown or plain text, as the file name picked says", async () => {
    useSermonSummaryStore.getState().applyResult("a\n\nb", ["a", "b"], 0, 1)
    saveDialog.mockResolvedValueOnce("/tmp/notes.txt")
    expect(await sermon.exportSummary()).toBe(true)
    expect(saveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/^Sermon summary \d{4}-\d\d-\d\d\.md$/),
      }),
    )
    const [path, text] = writeTextFile.mock.calls[0]!
    expect(path).toBe("/tmp/notes.txt")
    expect(text).toMatch(/^Sermon summary\n.* · 0 words heard\n\na\n\nb\n$/)
    expect(notify.success).toHaveBeenCalledWith("Summary saved", { detail: "/tmp/notes.txt" })

    saveDialog.mockResolvedValueOnce("/tmp/notes.md")
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[1]![1]).toMatch(/^# Sermon summary\n/)
  })

  it("writes to the exact path the dialog approved, as Markdown when it has no .txt", async () => {
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    saveDialog.mockResolvedValueOnce("/home/a/Sermon summary")
    expect(await sermon.exportSummary()).toBe(true)
    const [path, text] = writeTextFile.mock.calls[0]!
    expect(path).toBe("/home/a/Sermon summary")
    expect(text).toMatch(/^# Sermon summary\n/)
  })

  it("counts only this sermon's words when an earlier one was heard", async () => {
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, segments: [] })
    useTranscriptStore.getState().addSegment({ text: "one two three" } as never)
    useTranscriptStore.setState({ isTranscribing: false })
    later()
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.getState().addSegment({ text: "four five" } as never)
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    stop()

    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 2 words heard\n/)
  })

  it("does nothing when the operator cancels, and says so when the write fails", async () => {
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    saveDialog.mockResolvedValueOnce(null)
    expect(await sermon.exportSummary()).toBe(false)
    expect(writeTextFile).not.toHaveBeenCalled()

    saveDialog.mockResolvedValueOnce("/locked/summary.md")
    writeTextFile.mockRejectedValueOnce(new Error("denied"))
    expect(await sermon.exportSummary()).toBe(false)
    expect(notify.error).toHaveBeenCalledWith("Summary was not saved", { detail: "Error: denied" })
  })
})

describe("offering to save at the end", () => {
  beforeEach(() => {
    vi.mocked(notify.info).mockClear()
    island.reset()
    useSermonSummaryStore.getState().reset()
    useTranscriptStore.setState({ segments: [] })
    saveDialog.mockReset()
  })

  const saveOffers = () =>
    vi.mocked(notify.info).mock.calls.filter(([title]) => title === "Sermon summary is ready")

  it("offers a save when listening stops with points in hand", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(saveOffers()).toHaveLength(1)
    expect(saveOffers()[0]![1]).toMatchObject({ action: { label: "Save" } })
  })

  it("still offers when Sermon was turned off first, as its toggle does", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    useSermonSummaryStore.setState({ enabled: false })
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(saveOffers()).toHaveLength(1)
  })

  /** Points in the file the offer's Save writes. */
  async function saveFromOffer(index = -1): Promise<string> {
    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    writeTextFile.mockClear().mockResolvedValue(undefined)
    saveOffers().at(index)![1]!.action!.run()
    await tick()
    return writeTextFile.mock.calls[0]![1]
  }

  const listen = (on: boolean) => useTranscriptStore.setState({ isTranscribing: on })
  const segments = (...texts: string[]) =>
    useTranscriptStore.setState({ segments: texts.map((text) => ({ text })) as never })

  it("offers the save when a rewrite that was out at the stop comes back", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("grace comes first")
    const pending = sermon.refresh()
    listen(false)
    expect(saveOffers()).toHaveLength(0)

    finishSummary({ text: "Grace comes first.", paragraphs: ["Grace comes first."] })
    await pending
    stop()

    expect(saveOffers()).toHaveLength(1)
    expect(await saveFromOffer()).toMatch(/· 3 words heard\n\nGrace comes first\.\n$/)
  })

  it("saves the ended sermon from its offer after listening starts again", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("first sermon words")
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 3, 1)
    listen(false)

    later()
    segments()
    listen(true)
    useSermonSummaryStore.getState().applyResult("New point.", ["New point."], 0, 2)
    stop()

    expect(await saveFromOffer(0)).toMatch(/· 3 words heard\n\nOld point\.\n$/)
  })

  it("offers the ended sermon's save again after the dialog is cancelled or the write fails", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    listen(false)
    later()
    listen(true)
    useSermonSummaryStore.getState().applyResult("New point.", ["New point."], 0, 2)
    stop()
    const offers = saveOffers().length

    // Cancel: the offer comes back with the old points.
    saveDialog.mockResolvedValueOnce(null)
    saveOffers().at(-1)![1]!.action!.run()
    await tick()
    expect(saveOffers()).toHaveLength(offers + 1)

    // The write fails: the error has Save, which still has the old points.
    vi.mocked(notify.error).mockClear()
    saveDialog.mockResolvedValueOnce("/locked/summary.md")
    writeTextFile.mockClear().mockRejectedValueOnce(new Error("denied"))
    saveOffers().at(-1)![1]!.action!.run()
    await tick()
    const [title, options] = vi.mocked(notify.error).mock.calls.at(-1)!
    expect(title).toBe("Summary was not saved")
    expect(options?.action?.label).toBe("Save")

    // The error has its own row, so the offer stays up with its Save.
    expect(island.get().errors[0]?.title).toBe("Summary was not saved")
    island.clearNotice(island.get().errors[0]!.id)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")

    // Save from the offer, as the island does: the notice goes, then it runs.
    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    writeTextFile.mockClear().mockResolvedValue(undefined)
    const offer = island.get().notice!
    island.clearNotice(offer.id)
    offer.action!.run()
    await tick()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/\n\nOld point\.\n$/)
    // Saved, so neither the offer nor the error comes back.
    expect(island.get().notice?.title).toBe("Summary saved")
    island.clearNotice(island.get().notice!.id)
    expect(island.get().notice).toBeNull()
  })

  it("takes down the waiting offer once the failed save's own Save works", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    listen(false)
    stop()
    // The failed save is an error, in its own row beside the offer.
    const press = async () => {
      const n = island.get().errors[0] ?? island.get().notice!
      island.clearNotice(n.id)
      n.action!.run()
      await tick()
    }

    saveDialog.mockResolvedValueOnce("/locked/summary.md")
    writeTextFile.mockClear().mockRejectedValueOnce(new Error("denied"))
    await press()
    expect(island.get().errors[0]?.title).toBe("Summary was not saved")

    // Its Save, while the offer stays up beside it.
    saveDialog.mockResolvedValueOnce("/tmp/summary.md")
    writeTextFile.mockClear().mockResolvedValue(undefined)
    await press()
    expect(writeTextFile).toHaveBeenCalledTimes(1)
    expect(island.get().notice?.title).toBe("Summary saved")
    island.clearNotice(island.get().notice!.id)
    expect(island.get().notice).toBeNull()
  })

  it("keeps the offer for the final points when a save from before the last rewrite lands", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("grace comes first")
    useSermonSummaryStore.getState().applyResult("Earlier.", ["Earlier."], 0, 1)
    const pending = sermon.refresh()

    // Save from the piece while the rewrite is out. The dialog stays open.
    let pick: (path: string) => void = () => {}
    saveDialog.mockReturnValueOnce(new Promise<string>((r) => (pick = r)))
    writeTextFile.mockClear().mockResolvedValue(undefined)
    const saving = sermon.exportSummary()

    // Listening ends, then the rewrite finishes: the offer is for its points.
    listen(false)
    finishSummary({ text: "Final.", paragraphs: ["Final."] })
    await pending
    stop()
    expect(island.get().notice?.title).toBe("Sermon summary is ready")

    // The operator confirms the dialog, which writes the earlier points.
    pick("/tmp/summary.md")
    expect(await saving).toBe(true)
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/Earlier\.\n$/)
    expect(island.get().notice?.title).toBe("Summary saved")

    // The offer to save the final points is still there, and saves them.
    island.clearNotice(island.get().notice!.id)
    const offer = island.get().notice!
    expect(offer.title).toBe("Sermon summary is ready")
    saveDialog.mockResolvedValueOnce("/tmp/summary.md")
    writeTextFile.mockClear()
    island.clearNotice(offer.id)
    offer.action!.run()
    await tick()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/Final\.\n$/)
  })

  it("does not bring back a failed save's error once the summary is saved", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    listen(false)
    stop()

    saveDialog.mockResolvedValueOnce("/locked/summary.md")
    writeTextFile.mockClear().mockRejectedValueOnce(new Error("denied"))
    const offer = island.get().notice!
    island.clearNotice(offer.id)
    offer.action!.run()
    await tick()
    expect(island.get().errors[0]?.title).toBe("Summary was not saved")

    // Saved from the piece while the error is up. The error goes with it.
    saveDialog.mockResolvedValueOnce("/tmp/summary.md")
    writeTextFile.mockClear().mockResolvedValue(undefined)
    expect(await sermon.exportSummary()).toBe(true)
    expect(island.get().errors).toHaveLength(0)
    expect(island.get().notice?.title).toBe("Summary saved")
    island.clearNotice(island.get().notice!.id)
    expect(island.get().notice).toBeNull()
  })

  it("does not offer again after a cancel once the same sermon carries on", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    listen(false)
    let cancel: (path: string | null) => void = () => {}
    saveDialog.mockReturnValueOnce(new Promise((r) => (cancel = r)))
    saveOffers().at(-1)![1]!.action!.run()
    // Listening starts again while the dialog is open: the piece shows the points.
    listen(true)
    stop()
    const offers = saveOffers().length
    cancel(null)
    await tick()
    expect(saveOffers()).toHaveLength(offers)
  })

  it("finishes the ended sermon with a rewrite that lands after listening starts again", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("old sermon")
    const pending = sermon.refresh()
    listen(false)
    later()
    listen(true)
    finishSummary({ text: "Old point.", paragraphs: ["Old point."] })
    await pending
    stop()

    // The new sermon starts clean, and the old one can still be saved.
    expect(useSermonSummaryStore.getState().paragraphs).toEqual([])
    expect(saveOffers()).toHaveLength(1)
    expect(saveOffers()[0]![1]!.detail).toBe("The summary from before the new sermon started.")
    expect(await saveFromOffer()).toMatch(/Old point\.\n$/)
  })

  it("waits for a rewrite out at the stop and saves its points after listening starts again", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("old sermon")
    useSermonSummaryStore.getState().applyResult("Early point.", ["Early point."], 2, 1)
    const pending = sermon.refresh()
    listen(false)
    later()
    listen(true)
    expect(saveOffers()).toHaveLength(0)

    finishSummary({ text: "Final point.", paragraphs: ["Final point."] })
    await pending
    stop()

    expect(saveOffers()).toHaveLength(1)
    expect(await saveFromOffer()).toMatch(/\n\nFinal point\.\n$/)
  })

  it("offers again when listening starts before the summary was saved, and not once it was", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    listen(false)
    expect(saveOffers()).toHaveLength(1)
    later()
    listen(true)
    expect(saveOffers()).toHaveLength(2)
    expect(saveOffers()[1]![1]!.detail).toBe("The summary from before the new sermon started.")

    // Saved from the offer, so the next restart does not ask again.
    expect(await saveFromOffer()).toMatch(/Old point\.\n$/)
    useSermonSummaryStore.getState().applyResult("New point.", ["New point."], 0, 2)
    listen(false)
    expect(saveOffers()).toHaveLength(3)
    saveDialog.mockResolvedValueOnce("/tmp/new.md")
    await sermon.exportSummary()
    later()
    listen(true)
    stop()
    expect(saveOffers()).toHaveLength(3)
  })

  it("remembers the current sermon's save after the last one is saved from its offer", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    listen(false)
    later()
    listen(true)
    useSermonSummaryStore.getState().applyResult("New point.", ["New point."], 0, 2)
    // Save the current sermon, then the last one from its offer, still up.
    saveDialog.mockResolvedValueOnce("/tmp/new.md")
    await sermon.exportSummary()
    const offers = saveOffers().length
    expect(await saveFromOffer()).toMatch(/Old point\.\n$/)
    // The current sermon ends unchanged since its save, so there is nothing to offer.
    listen(false)
    stop()
    expect(saveOffers()).toHaveLength(offers)
  })

  it("offers an ended sermon's final points after a newer sermon has started and stopped", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    // Sermon A stops with a rewrite out.
    listen(true)
    segments("sermon a")
    useSermonSummaryStore.getState().applyResult("A early.", ["A early."], 2, 1)
    const pending = sermon.refresh()
    listen(false)
    // Sermon B starts and stops before A's reply lands.
    later()
    listen(true)
    useSermonSummaryStore.getState().applyResult("B point.", ["B point."], 0, 2)
    listen(false)
    finishSummary({ text: "A final.", paragraphs: ["A final."] })
    await pending
    stop()

    expect(await saveFromOffer()).toMatch(/\n\nA final\.\n$/)
  })

  it("carries on the same summary when listening starts again within ten minutes", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("the first half")
    useSermonSummaryStore.getState().applyResult("First half.", ["First half."], 3, 1)
    const generation = useSermonSummaryStore.getState().generation
    // The connection drops. Its error is up in its own row, beside the save offer.
    const error = island.notify({ tone: "error", title: "Transcription stopped" })
    listen(false)
    expect(island.get().errors[0]?.title).toBe("Transcription stopped")
    expect(island.get().notice?.title).toBe("Sermon summary is ready")

    listen(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      paragraphs: ["First half."],
      firstSegment: 0,
      generation,
    })
    // The same sermon carries on, so its offer is gone.
    island.clearNotice(error)
    expect(island.get().notice).toBeNull()

    segments("the first half", "and the second")
    useSermonSummaryStore
      .getState()
      .applyResult("First half.\n\nSecond half.", ["First half.", "Second half."], 6, 2)
    listen(false)
    stop()

    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    expect(await saveFromOffer()).toMatch(/· 6 words heard\n\nFirst half\.\n\nSecond half\.\n$/)
  })

  it("keeps a new sermon's offer for the last one beside an error, and saves its points", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    segments("old words")
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 2, 1)
    listen(false)
    // The operator lets the first offer go.
    island.clearNotice(island.get().notice!.id)

    // Later an unrelated error is up when the next sermon starts.
    later()
    const error = island.notify({ tone: "error", title: "Output lost" })
    listen(true)
    expect(useSermonSummaryStore.getState().paragraphs).toEqual([])
    expect(island.get().errors[0]?.title).toBe("Output lost")

    island.clearNotice(error)
    const offer = island.get().notice
    expect(offer).toMatchObject({ title: "Sermon summary is ready", action: { label: "Save" } })
    saveDialog.mockResolvedValueOnce("/tmp/old.txt")
    writeTextFile.mockClear().mockResolvedValue(undefined)
    island.clearNotice(offer!.id)
    offer!.action!.run()
    await tick()
    stop()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 2 words heard\n\nOld point\.\n$/)
  })

  it("takes down the save offer when the same sermon carries on", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    listen(true)
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    listen(false)
    const id = saveOffers()[0]![1]!.id!
    vi.mocked(notify.clear).mockClear()
    listen(true)
    stop()
    expect(notify.clear).toHaveBeenCalledWith(id)
  })

  it("stays quiet with no points, and offers beside the error of a stop that went wrong", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ isTranscribing: false })
    expect(saveOffers()).toHaveLength(0)

    useTranscriptStore.setState({ isTranscribing: true })
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    const error = island.notify({ tone: "error", title: "Microphone lost" })
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(island.get().errors[0]?.title).toBe("Microphone lost")
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    island.clearNotice(error)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
  })
})

describe("Sermon off and on with the mic left on", () => {
  beforeEach(() => {
    vi.mocked(notify.info).mockClear()
    island.reset()
    useSermonSummaryStore.getState().reset()
    useTranscriptStore.setState({ segments: [] })
  })

  const offers = () =>
    vi.mocked(notify.info).mock.calls.filter(([title]) => title === "Sermon summary is ready")
  const sermonOn = (on: boolean) => useSermonSummaryStore.setState({ enabled: on })

  /** Listening by hand, then Sermon on: a minute of points and timer, then Sermon off. */
  function preachThenOff(): number {
    sermonTimer.reset()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    sermonOn(true)
    useTranscriptStore.setState({ segments: [{ text: "first words" }] as never })
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 2, 1)
    skipped += 60_000
    sermonOn(false)
    return useSermonSummaryStore.getState().generation
  }

  it("offers the save when Sermon goes off, and carries on when it is back within ten minutes", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(offers()).toHaveLength(1)
    expect(sermonTimer.get().startedAt).toBeNull()

    vi.mocked(notify.clear).mockClear()
    sermonOn(true)
    expect(notify.clear).toHaveBeenCalledWith(offers()[0]![1]!.id)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      paragraphs: ["Old point."],
    })
    expect(sermonTimer.get().startedAt).not.toBeNull()
    expect(sermonTimer.elapsed()).toBeGreaterThanOrEqual(60_000)
    // Nothing was said while it was off, so nothing is left out.
    expect(useSermonSummaryStore.getState().skipped).toEqual([])

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("starts a new sermon when Sermon is back after ten minutes, with the mic on all along", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    later()
    // Words heard while Sermon was off are not the new sermon's.
    useTranscriptStore.setState({
      segments: [{ text: "first words" }, { text: "heard while off" }] as never,
    })
    vi.mocked(notify.info).mockClear()
    sermonOn(true)

    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation: generation + 1,
      paragraphs: [],
      firstSegment: 2,
    })
    expect(sermonTimer.elapsed()).toBeLessThan(1000)
    expect(notify.info).toHaveBeenCalledWith("Sermon timer started again", expect.anything())
    // The old points are offered again, since the piece no longer shows them.
    expect(offers().at(-1)![1]!.detail).toBe("The summary from before the new sermon started.")

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("starts a new sermon at Sermon on after ten minutes when the mic restarted while it was off", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    // A mic change while Sermon is off does not carry the ended sermon on.
    useTranscriptStore.setState({ isTranscribing: false })
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    expect(useSermonSummaryStore.getState().generation).toBe(generation)
    later()
    vi.mocked(notify.info).mockClear()
    sermonOn(true)

    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation: generation + 1,
      paragraphs: [],
    })
    expect(sermonTimer.elapsed()).toBeLessThan(1000)
    expect(offers().at(-1)![1]!.detail).toBe("The summary from before the new sermon started.")

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("carries the sermon on at Sermon on within ten minutes when the mic restarted while it was off", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    useTranscriptStore.setState({ isTranscribing: false })
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    sermonOn(true)

    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      paragraphs: ["Old point."],
    })
    expect(sermonTimer.elapsed()).toBeGreaterThanOrEqual(60_000)

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("leaves what was said while Sermon was off out of the sermon it carries on", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    preachThenOff()
    // The announcements, with the mic still on, then Sermon back within ten minutes.
    useTranscriptStore.getState().addSegment({ text: "coffee is in the hall" } as never)
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "and the close" } as never)
    expect(useSermonSummaryStore.getState().skipped).toEqual([[1, 2]])

    const pending = sermon.refresh()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "first words\nand the close" })

    // Off and on again leaves out the second gap as well.
    sermonOn(false)
    useTranscriptStore.getState().addSegment({ text: "let us pray" } as never)
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "amen" } as never)
    expect(useSermonSummaryStore.getState().skipped).toEqual([
      [1, 2],
      [3, 4],
    ])
    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    writeTextFile.mockReset().mockResolvedValue(undefined)
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 6 words heard\n/)

    // Sermon off runs the last rewrite for "amen", without the gaps.
    summaryArgs.length = 0
    sermonOn(false)
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "first words\nand the close\namen" })
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("counts a Try again after Sermon off as the stop's words, not the announcements after it", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    preachThenOff()
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "and the close" } as never)
    // Sermon off sends the last rewrite, and it fails.
    sermonOn(false)
    failSummary(new Error("offline"))
    await tick()
    // The announcements, then Try again in the piece.
    useTranscriptStore.getState().addSegment({ text: "coffee is in the hall today" } as never)
    const pending = sermon.refresh()
    finishSummary({ text: "Close.", paragraphs: ["Close."] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "first words\nand the close" })
    expect(useSermonSummaryStore.getState().wordCountAtLastRun).toBe(5)

    // Carried on, the sermon has heard those 5 words, so the next rewrite
    // waits for new ones as it would have without the announcements.
    sermonOn(true)
    expect(useSermonSummaryStore.getState().skipped).toEqual([[2, 3]])

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps words that land after a mic stop in the sermon it carries on", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "first words" } as never)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 2, 1)
    useTranscriptStore.setState({ isTranscribing: false })
    // The last words the service had in hand arrive after the stop.
    useTranscriptStore.getState().addSegment({ text: "still the sermon" } as never)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })

    expect(useSermonSummaryStore.getState().skipped).toEqual([])
    const pending = sermon.refresh()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "first words\nstill the sermon" })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("starts a new sermon with nothing left out after a carried-on one had a gap", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    useTranscriptStore.getState().addSegment({ text: "coffee is in the hall" } as never)
    sermonOn(true)
    expect(useSermonSummaryStore.getState().skipped).toEqual([[1, 2]])
    sermonOn(false)
    later()
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation: generation + 1,
      skipped: [],
      firstSegment: 2,
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the words before Sermon on when a rewrite of them was already written", () => {
    const stop = startSermonLoop()
    // Listening by hand with Sermon off begins the sermon. Rewrite now in the
    // piece still writes its points, and they keep the words they took in.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.setState({ segments: [{ text: "first words" }] as never })
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 2, 1)
    const { generation } = useSermonSummaryStore.getState()

    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      paragraphs: ["Old point."],
      firstSegment: 0,
      skipped: [],
    })
    expect(offers()).toHaveLength(0)

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("leaves words heard before Sermon on out when the mic was on by hand first", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    // The mic is on from the start of the service for verse detection.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship before the sermon" } as never)
    const { generation } = useSermonSummaryStore.getState()
    // The preacher starts.
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [[0, 1]] })

    const pending = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })
    expect(useSermonSummaryStore.getState().wordCountAtLastRun).toBe(3)
    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    writeTextFile.mockReset().mockResolvedValue(undefined)
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 3 words heard\n/)

    sermonOn(false)
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps a sermon the mic stopped out of a mic start after Sermon off", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "sermon words" } as never)
    useSermonSummaryStore.getState().applyResult("Point.", ["Point."], 2, 1)
    const { generation } = useSermonSummaryStore.getState()
    // The mic stops, then Sermon goes off, then the mic goes on by hand
    // within ten minutes and an announcement is heard.
    useTranscriptStore.setState({ isTranscribing: false })
    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "coffee in the hall" } as never)
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })
    expect(calls).not.toContain("summarize_transcript")
    expect(useSermonSummaryStore.getState().wordsAtStop).toBe(2)

    // Sermon on within ten minutes carries it on, without the announcement.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      skipped: [[1, 2]],
      wordsAtStop: null,
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the announcements out when Sermon goes on and off again with the mic stopped", () => {
    const stop = startSermonLoop()
    const generation = preachThenOff()
    // The announcements with the mic still on, then the mic stops.
    useTranscriptStore.getState().addSegment({ text: "coffee is in the hall" } as never)
    useTranscriptStore.setState({ isTranscribing: false })
    // Sermon on and off again while nothing listens moves nothing.
    sermonOn(true)
    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [[1, 2]] })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the words before Sermon on while a Rewrite now of them is out", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    // Listening by hand with Sermon off, then Rewrite now in the piece.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    sermonOn(true)
    expect(useSermonSummaryStore.getState().skipped).toEqual([])
    finishSummary({ text: "Worship.", paragraphs: ["Worship."] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "worship words" })
    expect(useSermonSummaryStore.getState().wordCountAtLastRun).toBe(2)

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  /** The mic on by hand with Sermon off, through the worship, then stopped. */
  async function worshipThenMicStop(): Promise<number> {
    const byHand = transcription.start()
    finishStart()
    await byHand
    useTranscriptStore.getState().addSegment({ text: "worship before the sermon" } as never)
    const { generation } = useSermonSummaryStore.getState()
    await transcription.stop()
    return generation
  }

  /** Sermon on, which starts the mic, as the operator clicks it. */
  async function sermonButton() {
    sermon.toggle()
    finishStart()
    await tick()
  }

  it("leaves the worship out when Sermon on starts the mic again within ten minutes of its stop", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    const generation = await worshipThenMicStop()
    await sermonButton()
    expect(useTranscriptStore.getState().isTranscribing).toBe(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [[0, 1]] })

    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    const pending = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await pending
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })
    expect(useSermonSummaryStore.getState().wordCountAtLastRun).toBe(3)
    saveDialog.mockResolvedValueOnce("/tmp/summary.txt")
    writeTextFile.mockReset().mockResolvedValue(undefined)
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 3 words heard\n/)

    sermon.toggle()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    stop()
  })

  it("starts a new sermon without the worship when Sermon on starts the mic after ten minutes", async () => {
    const stop = startSermonLoop()
    const generation = await worshipThenMicStop()
    later()
    await sermonButton()
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation: generation + 1,
      firstSegment: 1,
      skipped: [],
    })

    sermon.toggle()
    await tick()
    stop()
  })

  it("leaves the worship out when the mic restarts by hand and Sermon goes on after", async () => {
    const stop = startSermonLoop()
    const generation = await worshipThenMicStop()
    // A mic change with Sermon still off carries the sermon on and keeps every word.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "more worship" } as never)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [] })
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [[0, 2]] })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the words before the mic stop when a rewrite of them was written before Sermon on", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    const byHand = transcription.start()
    finishStart()
    await byHand
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    finishSummary({ text: "Worship.", paragraphs: ["Worship."] })
    await pending
    const { generation } = useSermonSummaryStore.getState()
    await transcription.stop()
    await sermonButton()
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      paragraphs: ["Worship."],
      skipped: [],
    })

    sermon.toggle()
    await tick()
    stop()
  })

  it("keeps the words before Sermon off when it is back on before the first rewrite", () => {
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "sermon words" } as never)
    const { generation } = useSermonSummaryStore.getState()
    sermonOn(false)
    useTranscriptStore.getState().addSegment({ text: "coffee in the hall" } as never)
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [[1, 2]] })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the sermon's words when the mic drops before the first rewrite and comes back", () => {
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "sermon words" } as never)
    const { generation } = useSermonSummaryStore.getState()
    useTranscriptStore.setState({ isTranscribing: false })
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [] })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("takes down a failed Rewrite now's Try again when Sermon on leaves every word out", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState().status).toBe("error")

    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      skipped: [[0, 1]],
      status: "idle",
      errorMessage: null,
      failedAt: null,
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("leaves the words before Sermon on out when the Rewrite now of them fails", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    sermonOn(true)
    expect(useSermonSummaryStore.getState().skipped).toEqual([])
    vi.mocked(notify.error).mockClear()
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({
      skipped: [[0, 1]],
      status: "idle",
      errorMessage: null,
      failedAt: null,
    })
    expect(notify.error).toHaveBeenCalledWith(
      "Sermon summary isn't updating",
      expect.objectContaining({ detail: expect.stringContaining("offline") }),
    )

    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    const next = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await next
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })

    sermonOn(false)
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("clears an earlier failure when a Try again of the words before Sermon on fails", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const first = sermon.refresh()
    failSummary(new Error("offline"))
    await first
    expect(useSermonSummaryStore.getState().failedAt).not.toBeNull()
    const again = sermon.refresh()
    sermonOn(true)
    failSummary(new Error("offline"))
    await again
    expect(useSermonSummaryStore.getState()).toMatchObject({
      skipped: [[0, 1]],
      status: "idle",
      errorMessage: null,
      failedAt: null,
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("leaves the words before Sermon on out when an edit sets aside the Rewrite now of them", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    sermonOn(true)
    useSermonSummaryStore.getState().addPoint("Mine.")
    finishSummary({ text: "Worship.", paragraphs: ["Worship."] })
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({
      skipped: [[0, 1]],
      paragraphs: ["Mine."],
      status: "idle",
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps a stopped sermon's transcript free of the words before Sermon on when the rewrite of them fails", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    // Sermon goes off before the reply, so the sermon stops with the worship in.
    sermonOn(false)
    expect(useSermonSummaryStore.getState().wordsAtStop).toBe(5)
    // The announcements after Sermon off stay out too.
    useTranscriptStore.getState().addSegment({ text: "coffee in the hall" } as never)
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({ skipped: [[0, 1]], wordsAtStop: 3 })

    // Try again rewrites the sermon alone.
    const again = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await again
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })

    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps words that land after a mic stop out when the rewrite of the worship fails", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    const byHand = transcription.start()
    finishStart()
    await byHand
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    // The mic stops with Sermon still on, then a late final segment lands.
    await transcription.stop()
    expect(useSermonSummaryStore.getState().wordsAtStop).toBe(5)
    useTranscriptStore.getState().addSegment({ text: "coffee in the hall" } as never)
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({ skipped: [[0, 1]], wordsAtStop: 3 })

    const again = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await again
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })

    useSermonSummaryStore.setState({ enabled: false })
    stop()
  })

  it("rebuilds a stopped sermon's transcript from where it began and saves what it kept", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    saveDialog.mockReset().mockResolvedValue("/tmp/summary.txt")
    writeTextFile.mockReset().mockResolvedValue(undefined)
    // An earlier sermon is already in the transcript, so this one starts at segment 1.
    useTranscriptStore.setState({ segments: [{ text: "earlier sermon words" }] as never })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    expect(useSermonSummaryStore.getState().firstSegment).toBe(1)
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const pending = sermon.refresh()
    sermonOn(true)
    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    sermonOn(false)
    expect(useSermonSummaryStore.getState().wordsAtStop).toBe(5)
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({ skipped: [[1, 2]], wordsAtStop: 3 })

    const again = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await again
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })
    expect(useSermonSummaryStore.getState().wordCountAtLastRun).toBe(3)
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 3 words heard\n/)

    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("keeps the words and shows the error when a second Rewrite now fails at Sermon on", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "worship words" } as never)
    const first = sermon.refresh()
    finishSummary({ text: "Worship.", paragraphs: ["Worship."] })
    await first
    useTranscriptStore.getState().addSegment({ text: "more worship" } as never)
    const second = sermon.refresh()
    sermonOn(true)
    vi.mocked(notify.error).mockClear()
    failSummary(new Error("offline"))
    await second
    expect(useSermonSummaryStore.getState()).toMatchObject({
      skipped: [],
      status: "error",
      paragraphs: ["Worship."],
    })
    expect(useSermonSummaryStore.getState().errorMessage).toContain("offline")
    expect(notify.error).toHaveBeenCalledTimes(1)

    sermonOn(false)
    // The stop runs the last rewrite, since the failed one left words out.
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  /** The mic on by hand with Sermon off, a Rewrite now of the worship, then the mic stop. */
  async function worshipRewriteOutThenMicStop(): Promise<{
    generation: number
    pending: Promise<void>
  }> {
    const byHand = transcription.start()
    finishStart()
    await byHand
    useTranscriptStore.getState().addSegment({ text: "worship before the sermon" } as never)
    const pending = sermon.refresh()
    const { generation } = useSermonSummaryStore.getState()
    await transcription.stop()
    return { generation, pending }
  }

  it("leaves the worship out when its rewrite fails after Sermon on carries on the mic stop", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    const { generation, pending } = await worshipRewriteOutThenMicStop()
    await sermonButton()
    expect(useSermonSummaryStore.getState()).toMatchObject({ generation, skipped: [] })
    vi.mocked(notify.error).mockClear()
    failSummary(new Error("offline"))
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      skipped: [[0, 1]],
      status: "idle",
      errorMessage: null,
      failedAt: null,
    })
    expect(notify.error).toHaveBeenCalledWith(
      "Sermon summary isn't updating",
      expect.objectContaining({ detail: expect.stringContaining("offline") }),
    )

    useTranscriptStore.getState().addSegment({ text: "grace comes first" } as never)
    const next = sermon.refresh()
    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await next
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })

    sermon.toggle()
    finishSummary({ text: "x", paragraphs: ["x"] })
    await tick()
    stop()
  })

  it("keeps the worship when its rewrite succeeds after Sermon on carries on the mic stop", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    const { generation, pending } = await worshipRewriteOutThenMicStop()
    await sermonButton()
    finishSummary({ text: "Worship.", paragraphs: ["Worship."] })
    await pending
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      skipped: [],
      paragraphs: ["Worship."],
      wordCountAtLastRun: 4,
    })

    sermon.toggle()
    await tick()
    stop()
  })

  it("starts a new sermon at Sermon on after ten minutes when the mic stopped before Sermon off", () => {
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.getState().addSegment({ text: "sermon words" } as never)
    useSermonSummaryStore.getState().applyResult("Point.", ["Point."], 2, 1)
    const { generation } = useSermonSummaryStore.getState()
    useTranscriptStore.setState({ isTranscribing: false })
    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    expect(useSermonSummaryStore.getState().generation).toBe(generation)
    later()
    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation: generation + 1,
      paragraphs: [],
    })

    sermonOn(false)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("does not send an empty sermon to be rewritten when words come after Sermon off", async () => {
    useSettingsStore.setState({ openrouterApiKey: "key" })
    const stop = startSermonLoop()
    sermonOn(true)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    // Sermon goes off before a word is heard, and an announcement follows.
    sermonOn(false)
    useTranscriptStore.getState().addSegment({ text: "coffee in the hall" } as never)
    expect(useSermonSummaryStore.getState().wordsAtStop).toBe(0)
    calls.length = 0
    await sermon.refresh()
    expect(calls).not.toContain("summarize_transcript")

    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("leaves the sermon alone when Sermon goes on and off while only Test mic listens", async () => {
    const stop = startSermonLoop()
    useTranscriptStore.setState({ segments: [{ text: "first words" }] as never })
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 2, 1)
    const { generation } = useSermonSummaryStore.getState()
    const test = transcription.startTest()
    finishStart()
    await test
    expect(transcription.testOnly()).toBe(true)

    sermonOn(true)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      generation,
      paragraphs: ["Old point."],
    })
    sermonOn(false)
    expect(offers()).toHaveLength(0)

    await transcription.stop()
    stop()
  })
})

describe("the last rewrite at the stop", () => {
  beforeEach(() => {
    vi.mocked(notify.info).mockClear()
    vi.mocked(notify.warn).mockClear()
    island.reset()
    useSettingsStore.setState({ openrouterApiKey: "key" })
    useSermonSummaryStore.getState().reset()
    useTranscriptStore.setState({ segments: [] })
    saveDialog.mockReset().mockResolvedValue("/tmp/summary.txt")
    writeTextFile.mockReset().mockResolvedValue(undefined)
  })

  const offered = (title: string) =>
    [...vi.mocked(notify.info).mock.calls, ...vi.mocked(notify.warn).mock.calls].filter(
      ([t]) => t === title,
    )

  /** A sermon whose closing point came after the last rewrite, then the stop. */
  function stopAfterClosingPoint() {
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({
      segments: [{ text: "grace comes first" }, { text: "and the closing point" }] as never,
    })
    useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 3, 1)
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })
  }

  async function save(offer: ReturnType<typeof offered>[number]) {
    offer[1]!.action!.run()
    await tick()
    return writeTextFile.mock.calls[0]![1]
  }

  it("rewrites the words after the last rewrite before it says the summary is ready", async () => {
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    expect(calls).toEqual(["summarize_transcript"])
    expect(summaryArgs.at(-1)).toMatchObject({
      transcript: "grace comes first\nand the closing point",
    })
    expect(useSermonSummaryStore.getState().status).toBe("updating")
    expect(offered("Sermon summary is ready")).toHaveLength(0)

    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await tick()
    stop()

    const [offer] = offered("Sermon summary is ready")
    expect(offered("Sermon summary misses the end")).toHaveLength(0)
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)
  })

  it("runs the last rewrite again with the edited points when an edit lands while it is out", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useTranscriptStore.setState({
      segments: [{ text: "grace comes first" }, { text: "and the closing point" }] as never,
    })
    useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 3, 1)
    calls.length = 0
    // Sermon off sends the last rewrite, and the operator fixes a word before it is back.
    useSermonSummaryStore.setState({ enabled: false })
    expect(calls).toEqual(["summarize_transcript"])
    useSermonSummaryStore.getState().editPoint(0, "Grace.", "Grace comes first.")
    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await tick()

    expect(calls).toEqual(["summarize_transcript", "summarize_transcript"])
    expect(summaryArgs.at(-1)).toMatchObject({ keep: ["Grace comes first."] })
    finishSummary({
      text: "Grace comes first.\n\nThe close.",
      paragraphs: ["Grace comes first.", "The close."],
    })
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(offered("Sermon summary misses the end")).toHaveLength(0)
    const [offer] = offered("Sermon summary is ready")
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nGrace comes first\.\n\nThe close\.\n$/)
  })

  it("saves the earlier points marked as a draft when the last rewrite fails", async () => {
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    failSummary(new Error("offline"))
    await tick()
    stop()

    expect(offered("Sermon summary is ready")).toHaveLength(0)
    const [offer] = offered("Sermon summary misses the end")
    expect(offer![1]!.detail).toMatch(
      /^Words after the last rewrite are not in it, so it saves as a draft\./,
    )
    // A draft is a warning, in amber.
    expect(vi.mocked(notify.warn).mock.calls.map(([t]) => t)).toEqual([
      "Sermon summary misses the end",
    ])
    const text = await save(offer!)
    expect(text).toMatch(/· 7 words heard\n\nDraft: it misses the end of the sermon/)
    expect(text).toMatch(/\n\nGrace\.\n$/)
    // A Save from the piece says so too.
    writeTextFile.mockClear()
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/\nDraft: /)
  })

  it("does not rewrite again when the last rewrite already heard every word", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ segments: [{ text: "grace comes first" }] as never })
    useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 3, 1)
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(calls).toEqual([])
    expect(offered("Sermon summary is ready")).toHaveLength(1)
  })

  it("does not rewrite at the stop before the first points, and has nothing to offer", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ segments: [{ text: "grace comes first" }] as never })
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(calls).toEqual([])
    expect(useSermonSummaryStore.getState().status).toBe("idle")
    expect(offered("Sermon summary is ready")).toHaveLength(0)
    expect(offered("Sermon summary misses the end")).toHaveLength(0)
  })

  it("offers a draft when there is no OpenRouter key for the words after the last rewrite", async () => {
    useSettingsStore.setState({ openrouterApiKey: "" })
    useUiStore.setState({ keyPrompt: null })
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    stop()

    expect(calls).toEqual([])
    expect(useUiStore.getState().keyPrompt).toBeNull()
    expect(offered("Sermon summary is ready")).toHaveLength(0)
    const [offer] = offered("Sermon summary misses the end")
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nDraft: /)
    writeTextFile.mockClear()
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/\nDraft: /)
  })

  it("does not call the points ready when a rewrite covered only part of the words", () => {
    useSettingsStore.setState({ openrouterApiKey: "" })
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ segments: [{ text: "grace comes first and last" }] as never })
    // The last rewrite heard 4 of the 5 words.
    useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 4, 1)
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(offered("Sermon summary is ready")).toHaveLength(0)
    expect(offered("Sermon summary misses the end")).toHaveLength(1)
  })

  it("marks a Save from the piece as a draft while the last rewrite is out", async () => {
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    expect(useSermonSummaryStore.getState().status).toBe("updating")

    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(
      /· 7 words heard\n\nDraft: [^\n]+\n\nGrace\.\n$/,
    )

    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await tick()
    stop()
    // The rewrite took in the end, so the file saved before it is not the summary.
    const [offer] = offered("Sermon summary is ready")
    writeTextFile.mockClear()
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)
  })

  it("calls the summary ready once Try again covers the words after a failed last rewrite", async () => {
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    failSummary(new Error("offline"))
    await tick()
    expect(offered("Sermon summary misses the end")).toHaveLength(1)

    const retry = sermon.refresh()
    expect(summaryArgs.at(-1)).toMatchObject({
      transcript: "grace comes first\nand the closing point",
    })
    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await retry
    stop()

    const [offer] = offered("Sermon summary is ready")
    const text = await save(offer!)
    expect(text).not.toMatch(/Draft/)
    expect(text).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)
    writeTextFile.mockClear()
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).not.toMatch(/Draft/)
  })

  it("keeps words heard after Sermon off out of the last rewrite and both saved files", async () => {
    const stop = startSermonLoop()
    // The mic is on by hand. Sermon goes off while a rewrite is out.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ segments: [{ text: "grace comes first" }] as never })
    const pending = sermon.refresh()
    useTranscriptStore.setState({
      segments: [{ text: "grace comes first" }, { text: "and the closing point" }] as never,
    })
    useSermonSummaryStore.setState({ enabled: false })
    // An announcement, with the mic still on.
    useTranscriptStore.setState({
      segments: [
        { text: "grace comes first" },
        { text: "and the closing point" },
        { text: "coffee is in the hall after the service" },
      ] as never,
    })
    calls.length = 0

    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await pending
    expect(calls).toEqual(["summarize_transcript"])
    expect(summaryArgs.at(-1)).toMatchObject({
      transcript: "grace comes first\nand the closing point",
    })
    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await tick()

    const [offer] = offered("Sermon summary is ready")
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)
    writeTextFile.mockClear()
    await sermon.exportSummary()
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)

    useTranscriptStore.setState({ isTranscribing: false })
    stop()
  })

  it("runs the last rewrite once a rewrite out at the stop lands, for the words after it", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ segments: [{ text: "grace comes first" }] as never })
    const pending = sermon.refresh()
    // The closing point comes while that rewrite is out, then the stop.
    useTranscriptStore.setState({
      segments: [{ text: "grace comes first" }, { text: "and the closing point" }] as never,
    })
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })
    expect(calls).toEqual([])

    finishSummary({ text: "Grace.", paragraphs: ["Grace."] })
    await pending
    expect(calls).toEqual(["summarize_transcript"])
    expect(summaryArgs.at(-1)).toMatchObject({
      transcript: "grace comes first\nand the closing point",
    })
    expect(offered("Sermon summary is ready")).toHaveLength(0)

    finishSummary({ text: "Grace.\n\nThe close.", paragraphs: ["Grace.", "The close."] })
    await tick()
    stop()

    const [offer] = offered("Sermon summary is ready")
    expect(await save(offer!)).toMatch(/· 7 words heard\n\nGrace\.\n\nThe close\.\n$/)
  })

  it.each([
    { when: "fails", edit: null, reply: () => failSummary(new Error("offline")), end: "Grace." },
    {
      when: "comes back after the operator edited the points",
      edit: () => useSermonSummaryStore.getState().editPoint(0, "Grace.", "Grace, mine."),
      reply: () => finishSummary({ text: "Grace.\n\nClose.", paragraphs: ["Grace.", "Close."] }),
      end: "Grace, mine.",
    },
  ])("offers a draft when the last rewrite $when after a new sermon began", async (c) => {
    const stop = startSermonLoop()
    stopAfterClosingPoint()
    expect(calls).toEqual(["summarize_transcript"])
    c.edit?.()
    later()
    useTranscriptStore.setState({ isTranscribing: true })
    c.reply()
    await tick()
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(offered("Sermon summary is ready")).toHaveLength(0)
    const [offer] = offered("Sermon summary misses the end")
    expect(offer![1]!.detail).toBe(
      "Words after the last rewrite are not in it, so it saves as a draft. The summary from before the new sermon started.",
    )
    const text = await save(offer!)
    expect(text).toMatch(/\nDraft: /)
    expect(text.endsWith(`\n\n${c.end}\n`)).toBe(true)
  })

  it("offers a sermon's points at once when an older sermon's rewrite is still out at its stop", async () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    // Sermon A stops with a rewrite out.
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ segments: [{ text: "sermon a" }] as never })
    useSermonSummaryStore.getState().applyResult("A early.", ["A early."], 2, 1)
    const pending = sermon.refresh()
    useTranscriptStore.setState({ isTranscribing: false })
    // Sermon B starts and has words after its last rewrite when it stops.
    later()
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({
      segments: [{ text: "sermon a" }, { text: "sermon b closing words" }] as never,
    })
    useSermonSummaryStore.getState().applyResult("B point.", ["B point."], 1, 2)
    calls.length = 0
    useTranscriptStore.setState({ isTranscribing: false })

    // A's rewrite holds the only slot, so B is offered at once, as a draft.
    expect(calls).toEqual([])
    const [draft] = offered("Sermon summary misses the end")
    expect(draft![1]!.detail).toBe(
      "Words after the last rewrite are not in it, so it saves as a draft. Save it to keep it. After 10 minutes, the next start is a new sermon.",
    )
    expect(offered("Sermon summary is ready")).toHaveLength(0)

    // Once A's rewrite is back, B's last rewrite runs on B's words alone.
    vi.mocked(notify.clear).mockClear()
    finishSummary({ text: "A final.", paragraphs: ["A final."] })
    await pending
    expect(calls).toEqual(["summarize_transcript"])
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "sermon b closing words" })
    expect(notify.clear).toHaveBeenCalledWith(draft![1]!.id)
    expect(offered("Sermon summary is ready")).toHaveLength(1)

    finishSummary({ text: "B point.\n\nB close.", paragraphs: ["B point.", "B close."] })
    await tick()
    stop()
    const b = offered("Sermon summary is ready").at(-1)
    expect(b![1]!.id).toBe(draft![1]!.id)
    expect(await save(b!)).toMatch(/· 4 words heard\n\nB point\.\n\nB close\.\n$/)
  })
})

describe("sermon.present", () => {
  it("adds the points as a deck and cues it into Preview", () => {
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.getState().applyResult("a\n\nb", ["a", "b"], 0, 1)
    sermon.present()

    const { items, cuedItem } = useScheduleStore.getState()
    expect(items).toHaveLength(1)
    expect(cuedItem?.id).toBe(items[0]!.id)

    // Sending again updates the same deck rather than adding another.
    useSermonSummaryStore.getState().dropPoint(1, "b")
    sermon.present()
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })

  it("keeps a live summary on its point when presented again", () => {
    const stop = startDeckFollow()
    try {
      useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
      useSermonSummaryStore.getState().reset()
      useSermonSummaryStore.getState().applyResult("a\n\nb\n\nc", ["a", "b", "c"], 0, 1)
      sermon.present()
      scheduleActions.commitLive()
      scheduleActions.nextSlide()
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)

      sermon.present()
      const s = useScheduleStore.getState()
      expect(s.liveSlideIndex).toBe(1)
      const { presentationId, ids } = useSermonSummaryStore.getState()
      expect(s.liveSlideId).toBe(`${presentationId}-${ids[1]}`)
    } finally {
      stop()
    }
  })

  describe("a point dropped while the summary is live", () => {
    /** Point b on air out of a, b, c, with deck follow running as in the app. */
    function bOnAir() {
      const stop = startDeckFollow()
      useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
      useBroadcastStore.getState().clearProgram()
      useSermonSummaryStore.getState().reset()
      useSermonSummaryStore.getState().applyResult("a\n\nb\n\nc", ["a", "b", "c"], 0, 1)
      sermon.present()
      scheduleActions.commitLive()
      scheduleActions.nextSlide()
      return stop
    }
    const onAir = () => {
      const el = useBroadcastStore.getState().programSlide?.elements[0]
      return el?.type === "text" ? el.text : undefined
    }

    it("dropping a point before the live one keeps Program on the live point", () => {
      const stop = bOnAir()
      try {
        expect(onAir()).toBe("b")
        useSermonSummaryStore.getState().dropPoint(0, "a")
        sermon.present()
        expect(onAir()).toBe("b")
        scheduleActions.nextSlide()
        expect(onAir()).toBe("c")
      } finally {
        stop()
      }
    })

    it("a rolling refresh that adds a point before the live one keeps Program on it", () => {
      const stop = bOnAir()
      try {
        const live = useScheduleStore.getState().liveSlideId
        useSermonSummaryStore.getState().applyResult("a\n\nx\n\nb\n\nc", ["a", "x", "b", "c"], 0, 2)
        sermon.present()
        expect(onAir()).toBe("b")
        expect(useScheduleStore.getState().liveSlideId).toBe(live)
        scheduleActions.nextSlide()
        expect(onAir()).toBe("c")
      } finally {
        stop()
      }
    })

    it("a refresh that rewords the live last point and adds one: Next airs the reworded point", () => {
      const stop = bOnAir()
      try {
        scheduleActions.nextSlide()
        expect(onAir()).toBe("c")
        useSermonSummaryStore
          .getState()
          .applyResult("a\n\nb\n\nc more\n\nd", ["a", "b", "c more", "d"], 0, 2)
        sermon.present()
        expect(onAir()).toBe("c")
        scheduleActions.nextSlide()
        expect(onAir()).toBe("c more")
        scheduleActions.nextSlide()
        expect(onAir()).toBe("d")
      } finally {
        stop()
      }
    })

    it("a one-point summary reworded with a point added: Next airs the reworded point", () => {
      const stop = startDeckFollow()
      try {
        useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
        useBroadcastStore.getState().clearProgram()
        useSermonSummaryStore.getState().reset()
        useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
        sermon.present()
        scheduleActions.commitLive()
        expect(onAir()).toBe("a")
        useSermonSummaryStore.getState().applyResult("a more\n\nb", ["a more", "b"], 0, 2)
        sermon.present()
        expect(onAir()).toBe("a")
        scheduleActions.nextSlide()
        expect(onAir()).toBe("a more")
      } finally {
        stop()
      }
    })

    it("dropping the live point cues the point after it, which is what Take keeps the place with", () => {
      const stop = bOnAir()
      try {
        useSermonSummaryStore.getState().dropPoint(1, "b")
        sermon.present()
        expect(useScheduleStore.getState().liveGap).not.toBeNull()
        // The deck is now a, c. Preview holds c, the point Next airs, and not
        // a, which sits at the cursor before the gap.
        expect(useScheduleStore.getState().cuedIndex).toBe(1)
        const cued = useBroadcastStore.getState().previewSlide?.elements[0]
        expect(cued?.type === "text" ? cued.text : undefined).toBe("c")
        expect(onAir()).toBe("b")
      } finally {
        stop()
      }
    })

    it("dropping the live point leaves Program alone, and Next airs the point after it", () => {
      const stop = bOnAir()
      try {
        useSermonSummaryStore.getState().dropPoint(1, "b")
        sermon.present()
        expect(onAir()).toBe("b")
        scheduleActions.nextSlide()
        expect(onAir()).toBe("c")
      } finally {
        stop()
      }
    })
  })

  it("cues new points without changing what is on air until Take", () => {
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.getState().applyResult("a\n\nb", ["a", "b"], 0, 1)
    sermon.present()
    scheduleActions.commitLive()
    scheduleActions.selectSlide(1)
    const text = (slide: { elements: unknown[] } | null) =>
      (slide?.elements[0] as { text?: string } | undefined)?.text
    const aired = useBroadcastStore.getState().programSlide
    expect(text(aired)).toBe("b")

    useSermonSummaryStore.getState().editPoint(1, "b", "B, reworded")
    sermon.present()

    // The audience still sees the slide that was on air, and it still counts
    // as on air. The new wording of that slide waits in Preview, so Take
    // keeps the place in the deck.
    const live = useBroadcastStore.getState()
    expect(live.programSlide).toBe(aired)
    expect(
      programShows(
        live,
        useScheduleStore.getState().liveItem,
        useScheduleStore.getState().liveSlideIndex,
      ),
    ).toBe(true)
    expect(text(live.previewSlide)).toBe("B, reworded")

    scheduleActions.commitLive()
    expect(text(useBroadcastStore.getState().programSlide)).toBe("B, reworded")
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
  })

  it("cues the first slide when Program was cleared, not the slide that was on air", () => {
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.getState().applyResult("a\n\nb\n\nc", ["a", "b", "c"], 0, 1)
    sermon.present()
    scheduleActions.commitLive()
    scheduleActions.selectSlide(2)
    useBroadcastStore.getState().clearProgram()

    sermon.present()
    expect(useScheduleStore.getState().cuedIndex).toBe(0)
  })

  it("cues the last slide when the slide on air is no longer in the deck", () => {
    useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null })
    useSermonSummaryStore.getState().reset()
    useSermonSummaryStore.getState().applyResult("a\n\nb\n\nc", ["a", "b", "c"], 0, 1)
    sermon.present()
    scheduleActions.commitLive()
    scheduleActions.selectSlide(2)

    useSermonSummaryStore.getState().dropPoint(2, "c")
    sermon.present()
    expect(useScheduleStore.getState().cuedIndex).toBe(1)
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
    // Present cues the new deck from its first slide, since this copy was not on air.
    const shown = useBroadcastStore.getState().previewSlide
    expect(words(shown)).toBe("second one")

    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().programSlide).toEqual(shown)
  })

  it("keeps Program black and unchanged when the live summary is refreshed under Black, and Take airs the new slides", () => {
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
    // The new slides wait in Preview.
    expect(words(bs.previewSlide)).toBe("second one")

    // B brings back what was on air, with its on-air mark. Program changes only on Take.
    bs.toggleBlack()
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    const after = useBroadcastStore.getState()
    expect(words(after.programSlide)).toBe("first two")
    expect(programShows(after, liveItem, liveSlideIndex)).toBe(true)

    scheduleActions.commitLive()
    expect(words(useBroadcastStore.getState().programSlide)).toBe("second one")
  })

  it("keeps Program clear and the live item as it was when a shorter summary arrives, and cues the new deck", () => {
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
    const { liveItem, liveSlideIndex, cuedIndex } = useScheduleStore.getState()
    expect(liveItem?.id).toBe(row.id)
    expect(liveSlideIndex).toBe(2)
    // Nothing of the deck is on air, so Preview starts from the first slide.
    expect(cuedIndex).toBe(0)
    expect(words(useBroadcastStore.getState().previewSlide)).toBe("second one")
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

describe("a mic change during a sermon", () => {
  const summaries = () => calls.filter((c) => c === "summarize_transcript").length
  const offers = () =>
    [...vi.mocked(notify.info).mock.calls, ...vi.mocked(notify.warn).mock.calls].filter(([title]) =>
      String(title).startsWith("Sermon summary"),
    ).length

  /** Sermon on and listening, with points that miss the last words heard. */
  async function preaching() {
    useSettingsStore.setState({ audioDeviceId: "usb-1", openrouterApiKey: "key" })
    sermon.toggle()
    finishStart()
    await tick()
    useTranscriptStore.getState().addSegment({ text: "grace alone" } as never)
    const first = sermon.refresh()
    finishSummary({ text: "grace", paragraphs: ["grace"] })
    await first
    useTranscriptStore.getState().addSegment({ text: "and faith alone" } as never)
    calls.length = 0
    vi.mocked(notify.info).mockClear()
    vi.mocked(notify.warn).mockClear()
  }

  it("is not the end of the sermon: no summary call, no offer, same generation", async () => {
    const stopEvents = startEvents()
    const stopLoop = startSermonLoop()
    try {
      await preaching()
      const generation = useSermonSummaryStore.getState().generation

      await switchMic("usb-2")

      expect(useTranscriptStore.getState().isTranscribing).toBe(true)
      expect(summaries()).toBe(0)
      expect(offers()).toBe(0)
      expect(useSermonSummaryStore.getState().generation).toBe(generation)
      expect(useSermonSummaryStore.getState().paragraphs).toEqual(["grace"])
    } finally {
      stopLoop()
      stopEvents()
    }
  })

  it("ends the sermon once when the restart is held by a failed stop", async () => {
    const stopEvents = startEvents()
    const stopLoop = startSermonLoop()
    try {
      await preaching()
      stopFails = "IPC bridge closed"
      useSettingsStore.getState().setAudioDeviceId("usb-2")
      await tick()
      await tick()
      stopFails = null

      expect(summaries()).toBe(1)
      finishSummary({ text: "grace and faith", paragraphs: ["grace and faith"] })
      await tick()
      expect(summaries()).toBe(1)
      expect(offers()).toBe(1)
    } finally {
      stopLoop()
      stopEvents()
      await transcription.stop()
    }
  })

  it("ends the sermon once when the restart's start is refused", async () => {
    const stopEvents = startEvents()
    const stopLoop = startSermonLoop()
    try {
      await preaching()
      useSettingsStore.getState().setAudioDeviceId("usb-2")
      await tick()
      expect(summaries()).toBe(0)
      refuseStart()
      await tick()
      await tick()

      expect(useTranscriptStore.getState().isTranscribing).toBe(false)
      expect(summaries()).toBe(1)
      finishSummary({ text: "grace and faith", paragraphs: ["grace and faith"] })
      await tick()
      expect(summaries()).toBe(1)
      expect(offers()).toBe(1)

      // The operator did not turn Sermon off, so a start by hand within ten
      // minutes carries the same sermon on, as after a plain stop.
      void transcription.start()
      finishStart()
      await tick()
      expect(useSermonSummaryStore.getState().wordsAtStop).toBeNull()
    } finally {
      stopLoop()
      stopEvents()
    }
  })

  it("ends the sermon once when the operator stops during the switch", async () => {
    const stopEvents = startEvents()
    const stopLoop = startSermonLoop()
    try {
      await preaching()
      holdStop = true
      useSettingsStore.getState().setAudioDeviceId("usb-2")
      await tick()
      holdStop = false
      // Stop pressed while the mic change's own stop is still out.
      const stopping = transcription.stop()
      passStop()
      await stopping
      await tick()
      await tick()

      expect(calls).not.toContain("start_transcription")
      expect(summaries()).toBe(1)
      finishSummary({ text: "grace and faith", paragraphs: ["grace and faith"] })
      await tick()
      expect(summaries()).toBe(1)
      expect(offers()).toBe(1)
    } finally {
      stopLoop()
      stopEvents()
    }
  })
})
