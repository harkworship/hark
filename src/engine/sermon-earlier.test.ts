import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_TRANSCRIPT_CHARS, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { island } from "./island"
import { OFF_GRACE_MS, resetSermonState, sermon, startSermonLoop } from "./sermon"
import { transcription } from "./transcription"

const { saveDialog, writeTextFile, askDialog } = vi.hoisted(() => ({
  saveDialog: vi.fn<(o: unknown) => Promise<string | null>>(),
  writeTextFile: vi.fn<(path: string, text: string) => Promise<void>>(),
  askDialog: vi.fn<(m: string, o: unknown) => Promise<boolean>>(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveDialog, ask: askDialog }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile }))

const calls: string[] = []
const summaryArgs: Record<string, unknown>[] = []
let finishSummary: (r: { text: string; paragraphs: string[] }) => void = () => {}
let finishStart: () => void = () => {}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    calls.push(cmd)
    if (cmd === "summarize_transcript") {
      summaryArgs.push(args!)
      return new Promise((resolve) => {
        finishSummary = resolve
      })
    }
    if (cmd === "start_transcription")
      return new Promise<void>((resolve) => {
        finishStart = resolve
      })
    return Promise.resolve()
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}))

const segment = (text: string) => useTranscriptStore.getState().addSegment({ text } as never)
const store = () => useSermonSummaryStore.getState()
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  resetSermonState()
  island.reset()
  calls.length = 0
  summaryArgs.length = 0
  saveDialog.mockReset().mockResolvedValue("/tmp/summary.md")
  writeTextFile.mockReset().mockResolvedValue(undefined)
  askDialog.mockReset().mockResolvedValue(true)
  useSettingsStore.setState({ openrouterApiKey: "key" })
  useSermonSummaryStore.setState({ enabled: false, earlier: [] })
  store().reset()
  useTranscriptStore.setState({
    segments: [],
    isTranscribing: false,
    isStarting: false,
    connectionStatus: "disconnected",
  })
  stop = startSermonLoop()
})

afterEach(async () => {
  // A rewrite left out would hold the only slot for the next test.
  for (let i = 0; i < 3; i++) {
    finishSummary({ text: "x", paragraphs: ["x"] })
    await vi.advanceTimersByTimeAsync(0)
  }
  stop()
  useSermonSummaryStore.setState({ enabled: false })
  await transcription.stop()
  vi.useRealTimers()
})

/** Sermon on through the toggle, so the mic is the sermon's, with words and a rewrite. */
async function preach(heard = 3) {
  sermon.toggle()
  finishStart()
  await vi.advanceTimersByTimeAsync(0)
  useTranscriptStore.setState({ connectionStatus: "connected" })
  segment("grace comes first")
  store().applyResult("Grace.", ["Grace."], heard, Date.now())
}

describe("an earlier sermon's summary", () => {
  it("stays in the store after the offer's 20 seconds until it is saved", async () => {
    await preach()
    useTranscriptStore.setState({ isTranscribing: false })
    expect(store().earlier).toHaveLength(0)

    // A restart after more than ten minutes begins a new sermon.
    await vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true })
    expect(store().paragraphs).toEqual([])
    expect(store().earlier).toMatchObject([{ paragraphs: ["Grace."], draft: false }])

    await vi.advanceTimersByTimeAsync(60_000)
    expect(island.get().notice).toBeNull()
    expect(store().earlier).toHaveLength(1)

    const id = store().earlier[0]!.id
    expect(await sermon.saveEarlier(id)).toBe(true)
    expect(writeTextFile.mock.calls[0]![1]).toMatch(/Grace\./)
    expect(store().earlier).toHaveLength(0)
  })

  it("keeps it when the save is cancelled", async () => {
    await preach()
    useTranscriptStore.setState({ isTranscribing: false })
    await vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true })

    saveDialog.mockResolvedValue(null)
    expect(await sermon.saveEarlier(store().earlier[0]!.id)).toBe(false)
    expect(store().earlier).toHaveLength(1)
  })

  it("asks before it dismisses points that were not saved", async () => {
    await preach()
    useTranscriptStore.setState({ isTranscribing: false })
    await vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true })
    const id = store().earlier[0]!.id

    askDialog.mockResolvedValue(false)
    expect(await sermon.dismissEarlier(id)).toBe(false)
    expect(store().earlier).toHaveLength(1)

    askDialog.mockResolvedValue(true)
    expect(await sermon.dismissEarlier(id)).toBe(true)
    expect(store().earlier).toHaveLength(0)
    expect(askDialog).toHaveBeenCalledTimes(2)
  })

  it("is not kept when the points were saved before the new sermon", async () => {
    await preach()
    useTranscriptStore.setState({ isTranscribing: false })
    await sermon.exportSummary()
    await vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true })
    expect(store().earlier).toHaveLength(0)
  })
})

describe("the ten minute rule", () => {
  it("counts the wall clock, which keeps going while the computer sleeps", async () => {
    await preach()
    useTranscriptStore.setState({ isTranscribing: false })
    // The monotonic clock stalls in sleep. Only Date moves on.
    vi.setSystemTime(Date.now() + RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true })
    expect(store().paragraphs).toEqual([])
  })
})

describe("words finalised just after Sermon off", () => {
  it("are in the last rewrite, and the stop does not wait for them", async () => {
    await preach(1)
    calls.length = 0
    sermon.toggle()
    // The stop went out at once.
    expect(calls).toContain("stop_transcription")
    expect(calls).not.toContain("summarize_transcript")

    await vi.advanceTimersByTimeAsync(OFF_GRACE_MS - 500)
    segment("and the closing point")
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toContain("summarize_transcript")
    expect(summaryArgs.at(-1)).toMatchObject({
      transcript: "grace comes first\nand the closing point",
    })
  })

  it("leave a word that lands after the grace out", async () => {
    await preach(1)
    sermon.toggle()
    await vi.advanceTimersByTimeAsync(OFF_GRACE_MS + 1)
    segment("announcements follow")
    await vi.advanceTimersByTimeAsync(10)
    expect(summaryArgs.at(-1)).toMatchObject({ transcript: "grace comes first" })
  })
})

describe("the transcript a rewrite sends", () => {
  it("is capped to its most recent words", async () => {
    const word = "grace "
    const long = word.repeat(Math.ceil((MAX_TRANSCRIPT_CHARS * 2) / word.length)).trim()
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    useSermonSummaryStore.setState({ enabled: true })
    segment(long)
    void sermon.refresh()
    const sent = summaryArgs.at(-1)!.transcript as string
    expect(sent.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    expect(sent.length).toBeGreaterThan(MAX_TRANSCRIPT_CHARS - 10)
    expect(sent.startsWith("grace")).toBe(true)
  })
})
