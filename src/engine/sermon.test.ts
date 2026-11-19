import { beforeEach, describe, expect, it, vi } from "vitest"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, startDeckFollow, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "./island"
import { notify } from "./notify"
import { sermon, startSermonLoop } from "./sermon"
import { transcription } from "./transcription"

const { saveDialog, writeTextFile } = vi.hoisted(() => ({
  saveDialog: vi.fn<(o: unknown) => Promise<string | null>>(),
  writeTextFile: vi.fn<(path: string, text: string) => Promise<void>>(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveDialog }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile }))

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

vi.mock("./notify", () => ({
  notify: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warn: vi.fn() },
}))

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

  it("stays quiet with no points, or after a stop that went wrong", () => {
    const stop = startSermonLoop()
    useSermonSummaryStore.setState({ enabled: true })
    useTranscriptStore.setState({ isTranscribing: true })
    useTranscriptStore.setState({ isTranscribing: false })

    useTranscriptStore.setState({ isTranscribing: true })
    useSermonSummaryStore.getState().applyResult("a", ["a"], 0, 1)
    island.notify({ tone: "error", title: "Microphone lost" })
    useTranscriptStore.setState({ isTranscribing: false })
    stop()

    expect(saveOffers()).toHaveLength(0)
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
})
