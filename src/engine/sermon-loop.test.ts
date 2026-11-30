import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAudioStore } from "@/stores/audio-store"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { island } from "./island"
import { notify } from "./notify"
import { sermon, startSermonLoop } from "./sermon"

const { rewrite } = vi.hoisted(() => ({
  rewrite: { calls: 0, fail: true },
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd !== "cloud_summarize") return Promise.resolve(null)
    rewrite.calls++
    return rewrite.fail
      ? Promise.reject({ kind: "upstream", message: "Hark Cloud is down", resets_at: null })
      : Promise.resolve({ title: "", points: ["Grace"], minutes_left: null })
  },
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

const SEC = 1000
let stop: () => void

/** Sermon on and listening, with enough words for a rewrite. */
function preaching() {
  useSermonSummaryStore.setState({ enabled: true })
  useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
  useTranscriptStore.getState().addSegment({
    id: "s1",
    text: "word ".repeat(200),
    is_final: true,
    confidence: 1,
    words: [],
    timestamp: 0,
  })
}

const failures = () =>
  vi.mocked(notify.error).mock.calls.filter(([title]) => title === "Sermon summary isn't updating")
    .length

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(notify, "error")
  island.reset()
  rewrite.calls = 0
  rewrite.fail = true
  useCloudStore.setState({ phase: "signedIn", email: "a@b.c", minutesLeft: null })
  useUiStore.setState({ keyPrompt: null })
  useAudioStore.setState({ sourceLost: false })
  useSermonSummaryStore.setState({ enabled: false })
  useSermonSummaryStore.getState().reset()
  useTranscriptStore.setState({
    isTranscribing: false,
    connectionStatus: "disconnected",
    segments: [],
  })
  stop = startSermonLoop()
})

afterEach(() => {
  stop()
  useSermonSummaryStore.setState({ enabled: false })
  useTranscriptStore.setState({ isTranscribing: false })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("the rolling summary after a failed rewrite", () => {
  it("tries once and says so once in a minute of polls, with Try again there throughout", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(rewrite.calls).toBe(1)
    expect(useSermonSummaryStore.getState().status).toBe("error")

    for (let s = 4; s < 60; s += 4) {
      await vi.advanceTimersByTimeAsync(4 * SEC)
      // The piece shows Try again only while the status is "error".
      expect(useSermonSummaryStore.getState().status).toBe("error")
    }
    expect(rewrite.calls).toBe(1)
    expect(failures()).toBe(1)
  })

  it("sends Try again at once, and a repeat failure replaces the notice", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(rewrite.calls).toBe(1)

    const again = sermon.refresh()
    expect(rewrite.calls).toBe(2)
    await again
    // The notice is up, so the repeat does not post it again.
    expect(failures()).toBe(1)
    expect(island.get().errors).toHaveLength(1)
    expect(island.get().errors[0]).toMatchObject({ title: "Sermon summary isn't updating" })
  })

  it("backs off 1, 2, 4 and then every 8 minutes, with one notice for all of it", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(rewrite.calls).toBe(1)
    const MIN = 60 * SEC
    // After the n-th failure the next try comes this long after it.
    for (const [calls, wait] of [
      [2, 1 * MIN],
      [3, 2 * MIN],
      [4, 4 * MIN],
      [5, 8 * MIN],
      [6, 8 * MIN],
    ] as const) {
      await vi.advanceTimersByTimeAsync(wait - 8 * SEC)
      expect(rewrite.calls).toBe(calls - 1)
      await vi.advanceTimersByTimeAsync(8 * SEC)
      expect(rewrite.calls).toBe(calls)
    }
    expect(failures()).toBe(1)
    expect(island.get().errors).toHaveLength(1)
  })

  it("offers Retry on the notice, which tries now and clears it when it works", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    const [notice] = island.get().errors
    expect(notice!.action?.label).toBe("Retry")

    rewrite.fail = false
    notice!.action!.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(rewrite.calls).toBe(2)
    expect(island.get().errors).toHaveLength(0)
    expect(useSermonSummaryStore.getState().failures).toBe(0)
  })

  it("takes the notice down when the sermon ends, and a new failure posts it again", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(island.get().errors).toHaveLength(1)
    useTranscriptStore.setState({ isTranscribing: false })
    expect(island.get().errors).toHaveLength(0)

    useTranscriptStore.setState({ isTranscribing: true })
    await sermon.refresh()
    expect(failures()).toBe(2)
    expect(island.get().errors).toHaveLength(1)
  })

  it("keeps an Undo up beside the failure, which has its own row", async () => {
    preaching()
    notify.info("Sermon timer reset", {
      id: "sermon-timer-reset",
      ms: 20 * SEC,
      action: { label: "Undo", run: () => {} },
    })
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(island.get().errors[0]).toMatchObject({ title: "Sermon summary isn't updating" })
    expect(island.get().notice).toMatchObject({ title: "Sermon timer reset" })

    await sermon.refresh()
    expect(island.get().errors[0]).toMatchObject({ title: "Sermon summary isn't updating" })
    notify.clear("sermon-summary-failed")
    expect(island.get().errors).toHaveLength(0)
    expect(island.get().notice).toMatchObject({ title: "Sermon timer reset" })
  })

  it("tries again by itself after the minute, and a success clears the error", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    rewrite.fail = false
    await vi.advanceTimersByTimeAsync(56 * SEC)
    expect(rewrite.calls).toBe(1)

    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(rewrite.calls).toBe(2)
    expect(useSermonSummaryStore.getState()).toMatchObject({
      status: "idle",
      errorMessage: null,
      failedAt: null,
      paragraphs: ["Grace"],
    })
  })

  it("asks to sign in once a sermon, and again on Try again", async () => {
    useCloudStore.setState({ phase: "signedOut" })
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(useUiStore.getState().keyPrompt).toBe("cloud")

    // The operator closes the ask. The next polls leave it closed.
    useUiStore.setState({ keyPrompt: null })
    await vi.advanceTimersByTimeAsync(60 * SEC)
    expect(useUiStore.getState().keyPrompt).toBe(null)

    await sermon.refresh()
    expect(useUiStore.getState().keyPrompt).toBe("cloud")
  })
})
