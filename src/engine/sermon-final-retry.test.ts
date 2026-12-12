import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { island } from "./island"
import { resetSermonState, sermon, startSermonLoop } from "./sermon"
import { transcription } from "./transcription"

const { saveDialog, writeTextFile } = vi.hoisted(() => ({
  saveDialog: vi.fn<(o: unknown) => Promise<string | null>>(),
  writeTextFile: vi.fn<(path: string, text: string) => Promise<void>>(),
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveDialog, ask: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile }))

const cloud = vi.hoisted(() => ({
  sent: 0,
  /** What the next summary calls answer, in order. The last one repeats. */
  answers: [] as ("busy" | "ok")[],
  startDone: () => {},
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd === "cloud_summarize") {
      cloud.sent++
      const answer = cloud.answers.length > 1 ? cloud.answers.shift()! : cloud.answers[0]!
      return answer === "busy"
        ? Promise.reject({ kind: "busy", message: "Hark Cloud is busy.", resets_at: null })
        : Promise.resolve({ title: "Grace", points: ["Grace, in full."], minutes_left: 30 })
    }
    if (cmd === "start_transcription")
      return new Promise<void>((resolve) => {
        cloud.startDone = resolve
      })
    return Promise.resolve()
  },
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

const segment = (text: string) => useTranscriptStore.getState().addSegment({ text } as never)
const store = () => useSermonSummaryStore.getState()
const failed = () => island.get().errors.find((n) => n.id === "sermon-summary-failed")
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  resetSermonState()
  island.reset()
  cloud.sent = 0
  cloud.answers = ["busy"]
  saveDialog.mockReset().mockResolvedValue("/tmp/summary.md")
  writeTextFile.mockReset().mockResolvedValue(undefined)
  useCloudStore.setState({ phase: "signedIn", email: "a@b.c" })
  useSermonSummaryStore.setState({ enabled: false, earlier: [] })
  store().reset()
  useTranscriptStore.setState({
    segments: [],
    isTranscribing: false,
    isStarting: false,
    connectionStatus: "disconnected",
  })
  stop = startSermonLoop()
  // A sermon with points that miss its last words, so the stop sends a last rewrite.
  sermon.toggle()
  cloud.startDone()
  await vi.advanceTimersByTimeAsync(0)
  useTranscriptStore.setState({ connectionStatus: "connected" })
  segment("grace comes first and then some more words")
  store().applyResult("Grace.", ["Grace."], 1, Date.now())
})

afterEach(async () => {
  stop()
  useSermonSummaryStore.setState({ enabled: false })
  await transcription.stop()
  vi.useRealTimers()
})

/** The sermon stops and the last rewrite goes out, and Hark Cloud says busy. */
async function stopAndGetBusy() {
  useTranscriptStore.setState({ isTranscribing: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(cloud.sent).toBe(1)
}

describe("the last rewrite when Hark Cloud is busy", () => {
  it("is tried once more about five seconds later, and the summary lands", async () => {
    await stopAndGetBusy()
    cloud.answers = ["ok"]
    await vi.advanceTimersByTimeAsync(4_900)
    expect(cloud.sent).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(cloud.sent).toBe(2)
    expect(store().paragraphs).toEqual(["Grace, in full."])
    expect(failed()).toBeUndefined()
  })

  it("holds the save offer back while it waits", async () => {
    await stopAndGetBusy()
    expect(island.get().notice?.title).not.toBe("Sermon summary is ready")
    expect(island.get().notice?.title).not.toBe("Sermon summary misses the end")
    await vi.advanceTimersByTimeAsync(5_100)
  })

  it("is tried only once: a second busy keeps the last version and offers Retry", async () => {
    await stopAndGetBusy()
    await vi.advanceTimersByTimeAsync(5_100)
    expect(cloud.sent).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cloud.sent).toBe(2)
    expect(store().paragraphs).toEqual(["Grace."])
    expect(failed()?.action?.label).toBe("Retry")
  })

  it("is dropped when listening starts again", async () => {
    await stopAndGetBusy()
    await vi.advanceTimersByTimeAsync(2_000)
    cloud.answers = ["ok"]
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cloud.sent).toBe(1)
  })

  it("is dropped when a new sermon starts", async () => {
    await stopAndGetBusy()
    await vi.advanceTimersByTimeAsync(2_000)
    cloud.answers = ["ok"]
    // The clock moves on past ten minutes without the retry's wait running out.
    vi.setSystemTime(Date.now() + RESUME_WITHIN_MS + 1)
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cloud.sent).toBe(1)
  })

  it("is dropped when the operator signs out", async () => {
    await stopAndGetBusy()
    useCloudStore.setState({ phase: "signedOut" })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cloud.sent).toBe(1)
  })

  it("is dropped when the summary is saved while it waits", async () => {
    await stopAndGetBusy()
    cloud.answers = ["ok"]
    await sermon.exportSummary()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writeTextFile).toHaveBeenCalledTimes(1)
    expect(cloud.sent).toBe(1)
  })
})
