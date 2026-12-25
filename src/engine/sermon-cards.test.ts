// @vitest-environment jsdom
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { open } from "@tauri-apps/plugin-dialog"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { freeAccount } from "@/test/cloud-account"
import { island } from "./island"
import { currentSermon } from "./remote-sermon"
import {
  LONG_SERMON_MS,
  OFF_GRACE_MS,
  resetSermonState,
  resumeWindowNow,
  sermon,
  showSummaryProblem,
  startSermonLoop,
  useResumeWindow,
  WRITE_GIVE_UP_MS,
} from "./sermon"
import { refuse } from "./sermon/resume"
import { sermonTimer } from "./sermon-timer"
import { transcription } from "./transcription"

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), ask: vi.fn(), open: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

const cloud = vi.hoisted(() => ({
  sent: 0,
  /** The next summary call never answers, until `release`. */
  hold: false,
  release: () => {},
  minutesLeft: 30,
  folderThere: true,
  writes: [] as { folder: string; name: string; alt: string; overwrite: boolean; text: string }[],
  /** Why the folder can't be written to, when a test sets it. */
  writeFails: null as string | null,
  /** The next write waits for `writeDone`, as on a slow drive. */
  holdWrite: false,
  writeDone: () => {},
  opened: [] as string[],
  startDone: () => {},
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "cloud_summarize") {
      cloud.sent++
      const answer = () =>
        Promise.resolve({
          title: "Grace",
          points: [`Grace, in full ${cloud.sent}.`],
          minutes_left: cloud.minutesLeft,
        })
      if (!cloud.hold) return answer()
      cloud.hold = false
      return new Promise((done) => {
        cloud.release = () => done(answer())
      })
    }
    if (cmd === "start_transcription")
      return new Promise<void>((resolve) => {
        cloud.startDone = resolve
      })
    if (cmd === "summary_folder_exists") return Promise.resolve(cloud.folderThere)
    if (cmd === "summary_write_file") {
      const w = args as (typeof cloud.writes)[number]
      if (cloud.writeFails) return Promise.reject(cloud.writeFails)
      cloud.writes.push(w)
      const path = `${w.folder}/${w.name}`
      if (!cloud.holdWrite) return Promise.resolve(path)
      cloud.holdWrite = false
      return new Promise((done) => {
        cloud.writeDone = () => done(path)
      })
    }
    if (cmd === "summary_open_file") {
      cloud.opened.push(args.path as string)
      return Promise.resolve()
    }
    return Promise.resolve()
  },
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

const SEC = 1000
const MIN = 60 * SEC
/** Enough new words for the rolling summary to want a rewrite. */
function manyWords() {
  for (const [i, timestamp] of [0, 10_000, 20_000].entries()) {
    useTranscriptStore.getState().addSegment({
      id: `many${i}`,
      text: "word ".repeat(70),
      is_final: true,
      confidence: 1,
      words: [],
      timestamp,
    } as never)
  }
}
const segment = (text: string) => useTranscriptStore.getState().addSegment({ text } as never)
const notice = () => island.get().notice
const listening = (on: boolean) =>
  useTranscriptStore.setState({
    isTranscribing: on,
    connectionStatus: on ? "connected" : "disconnected",
  })
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 15, 18, 5, 0) })
  resetSermonState()
  sermonTimer.reset()
  island.reset()
  cloud.sent = 0
  cloud.hold = false
  cloud.minutesLeft = 30
  cloud.folderThere = true
  cloud.writes = []
  cloud.writeFails = null
  cloud.holdWrite = false
  cloud.opened = []
  useCloudStore.setState({ phase: "signedIn", email: "a@b.c", account: null })
  useSettingsStore.setState({ summariesEnabled: true, autoSaveSummaries: false, summaryFolder: "" })
  useSermonSummaryStore.setState({ enabled: false, earlier: [] })
  useSermonSummaryStore.getState().reset()
  useTranscriptStore.setState({
    segments: [],
    isTranscribing: false,
    isStarting: false,
    connectionStatus: "disconnected",
  })
  stop = startSermonLoop()
  sermon.toggle()
  cloud.startDone()
  await vi.advanceTimersByTimeAsync(0)
  listening(true)
  segment("grace comes first and then some more words")
  useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 1, Date.now())
})

afterEach(async () => {
  stop()
  useSermonSummaryStore.setState({ enabled: false })
  await transcription.stop()
  vi.useRealTimers()
})

/** Listening stops, and the last rewrite and its offer have had time to go by. */
async function endSermon() {
  listening(false)
  await vi.advanceTimersByTimeAsync(OFF_GRACE_MS + 2 * SEC)
}

/** Another stretch of the same sermon: it listens again and says something. */
async function listenAgain() {
  listening(true)
  await vi.advanceTimersByTimeAsync(0)
  segment("and a few more words after the break")
}

describe("the wait for the last rewrite", () => {
  it("shows Writing, then Still writing, and gives up with a draft after two minutes", async () => {
    cloud.hold = true
    listening(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.sent).toBe(1)
    expect(notice()).toMatchObject({ tone: "busy", title: "Writing the sermon summary" })

    await vi.advanceTimersByTimeAsync(40 * SEC)
    expect(notice()).toMatchObject({ tone: "busy", title: "Still writing the sermon summary" })

    await vi.advanceTimersByTimeAsync(WRITE_GIVE_UP_MS - 40 * SEC - 1)
    expect(notice()?.title).toBe("Still writing the sermon summary")
    await vi.advanceTimersByTimeAsync(2)
    expect(notice()).toMatchObject({
      tone: "warn",
      title: "Sermon summary is a draft",
      detail: "The last few minutes didn't reach Hark Cloud, so the ending is missing.",
      action: { label: "Save" },
    })
  })

  it("gives up in 120 seconds and no later", () => {
    expect(WRITE_GIVE_UP_MS).toBe(2 * MIN)
  })

  it("skips the writing card and offers the draft at once when Hark Cloud is out of reach", async () => {
    useCloudStore.setState({ offline: true })
    try {
      listening(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(cloud.sent).toBe(0)
      expect(notice()?.title).toBe("Sermon summary is a draft")
    } finally {
      useCloudStore.setState({ offline: false })
    }
  })

  it("offers the draft at once when a rewrite is still out but Hark Cloud is out of reach", async () => {
    cloud.hold = true
    manyWords()
    await vi.advanceTimersByTimeAsync(MIN)
    expect(cloud.sent).toBe(1)
    useCloudStore.setState({ offline: true })
    try {
      listening(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(notice()?.title).toBe("Sermon summary is a draft")
    } finally {
      useCloudStore.setState({ offline: false })
    }
  })
})

describe("saving into the summary folder", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      autoSaveSummaries: true,
      summaryFolder: "/home/ama/Documents/Sermons",
    })
  })

  it("writes the file with no dialog, names it by date and offers Open", async () => {
    await endSermon()
    expect(cloud.writes).toHaveLength(1)
    expect(cloud.writes[0]).toMatchObject({
      folder: "/home/ama/Documents/Sermons",
      name: "Sermon summary 2026-12-15.md",
      overwrite: false,
    })
    expect(cloud.writes[0]!.text).toContain("Grace, in full 1.")
    expect(notice()).toMatchObject({
      tone: "success",
      title: "Summary saved in Sermons",
      detail: "Sermon summary 2026-12-15.md",
      action: { label: "Open" },
    })
    notice()!.action!.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.opened).toEqual(["/home/ama/Documents/Sermons/Sermon summary 2026-12-15.md"])
  })

  it("says why it wasn't saved, and saves in the folder picked next", async () => {
    cloud.writeFails = "Hark couldn't save it: the disk is full. Free some space, then try again."
    await endSermon()
    const failed = island.get().errors[0]
    expect(failed).toMatchObject({
      title: "Summary was not saved",
      action: { label: "Choose folder" },
    })
    expect(failed!.detail).toBe(
      "Hark couldn't save it: the disk is full. Free some space, then try again. Or pick another folder, and it saves there.",
    )
    cloud.writeFails = null
    vi.mocked(open).mockResolvedValueOnce("/media/usb/Sermons" as never)
    failed!.action!.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.writes.map((w) => w.folder)).toEqual(["/media/usb/Sermons"])
    expect(island.get().errors).toEqual([])
  })

  it("says so when the folder picker doesn't open, and still offers to save", async () => {
    cloud.writeFails = "Hark couldn't save it: the disk is full. Free some space, then try again."
    await endSermon()
    vi.mocked(open).mockRejectedValueOnce("no portal")
    island.get().errors[0]!.action!.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.get().errors[0]).toMatchObject({
      title: "Hark couldn't open the folder picker",
      detail: "no portal",
    })
    expect(notice()?.action?.label).toBe("Save")
  })

  it("finishes a slow save of the draft before it saves the whole summary over it", async () => {
    cloud.hold = true
    cloud.holdWrite = true
    listening(false)
    await vi.advanceTimersByTimeAsync(WRITE_GIVE_UP_MS + SEC)
    expect(cloud.writes).toHaveLength(1)
    // The last rewrite arrives while the draft is still being written.
    cloud.release()
    await vi.advanceTimersByTimeAsync(SEC)
    expect(cloud.writes).toHaveLength(1)
    cloud.writeDone()
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.writes.map((w) => [w.name, w.overwrite])).toEqual([
      ["Sermon summary 2026-12-15.md", false],
      ["Sermon summary 2026-12-15.md", true],
    ])
    expect(cloud.writes[0]!.text).not.toContain("Grace, in full")
    expect(cloud.writes[1]!.text).toContain("Grace, in full 1.")
    expect(notice()?.title).toBe("Summary saved in Sermons")
  })

  it("falls back to the Save offer when the folder is gone", async () => {
    cloud.folderThere = false
    await endSermon()
    expect(cloud.writes).toHaveLength(0)
    expect(notice()).toMatchObject({ title: "Sermon summary is ready", action: { label: "Save" } })
  })

  it("keeps the Save offer when auto-save is off", async () => {
    useSettingsStore.setState({ autoSaveSummaries: false })
    await endSermon()
    expect(cloud.writes).toHaveLength(0)
    expect(notice()?.action?.label).toBe("Save")
  })

  it("resuming writes over the same file", async () => {
    await endSermon()
    await listenAgain()
    await endSermon()
    expect(cloud.writes.map((w) => [w.name, w.overwrite])).toEqual([
      ["Sermon summary 2026-12-15.md", false],
      ["Sermon summary 2026-12-15.md", true],
    ])
  })

  it("adds the start time to a second sermon on the same day", async () => {
    await endSermon()
    // Past the resume window, so the next start is a new sermon.
    await vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS + MIN)
    listening(true)
    await vi.advanceTimersByTimeAsync(0)
    segment("a second service with its own words")
    useSermonSummaryStore.getState().applyResult("Second.", ["Second."], 1, Date.now())
    await endSermon()
    expect(cloud.writes).toHaveLength(2)
    expect(cloud.writes[1]!.overwrite).toBe(false)
    expect(cloud.writes[1]!.name).toMatch(/^Sermon summary 2026-12-15 \d\d-\d\d\.md$/)
  })
})

describe("listening with Sermon never pressed", () => {
  beforeEach(async () => {
    stop()
    listening(false)
    useSermonSummaryStore.setState({ enabled: false })
    useSermonSummaryStore.getState().reset()
    useTranscriptStore.setState({ segments: [] })
    resetSermonState()
    sermonTimer.reset()
    island.reset()
    stop = startSermonLoop()
    await listenAgain()
  })

  it.each([true, false])(
    "says nothing of a sermon at the stop, and offers no resume (summaries on: %s)",
    async (summariesEnabled) => {
      useSettingsStore.setState({ summariesEnabled })
      await endSermon()
      expect(notice()).toBeNull()
      expect(resumeWindowNow()).toBeNull()

      // The first press of Sermon starts one. It picks nothing up.
      sermon.toggle()
      cloud.startDone()
      await vi.advanceTimersByTimeAsync(0)
      await listenAgain()
      expect(notice()).toBeNull()
      await endSermon()
      expect(notice()?.title).toMatch(/^Sermon ended at/)
      expect(resumeWindowNow()).not.toBeNull()
    },
  )

  it("still offers both for a sermon that listening alone carried on", async () => {
    useSermonSummaryStore.setState({ enabled: true })
    await endSermon()
    // Its next start was refused, which puts Sermon back off.
    refuse()
    await listenAgain()
    expect(notice()?.title).toBe("Sermon picked up again")
    await endSermon()
    expect(notice()?.title).toMatch(/^Sermon ended at/)
    expect(resumeWindowNow()).not.toBeNull()
  })

  it("still offers both for a summary written by hand", async () => {
    useSermonSummaryStore.getState().applyResult("Grace.", ["Grace."], 20, Date.now())
    await endSermon()
    expect(notice()?.title).toBe("Sermon summary is ready")
    expect(resumeWindowNow()).not.toBeNull()
  })
})

describe("the window to resume", () => {
  let seen: ({ minutes: number } | null)[] = []
  let unmount = () => {}
  beforeEach(() => {
    seen = []
    const host = document.createElement("div")
    const root = createRoot(host)
    function Probe() {
      seen.push(useResumeWindow())
      return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    act(() => root.render(createElement(Probe)))
    unmount = () => act(() => root.unmount())
  })
  afterEach(() => unmount())
  const now = () => seen.at(-1)

  it("opens at the stop with the minutes so far, and closes after ten minutes", async () => {
    expect(now()).toBeNull()
    await act(async () => endSermon())
    expect(now()).toMatchObject({ minutes: expect.any(Number) })
    const used = OFF_GRACE_MS + 2 * SEC
    await act(async () => vi.advanceTimersByTimeAsync(RESUME_WITHIN_MS - used - SEC))
    expect(now()).not.toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(2 * SEC))
    expect(now()).toBeNull()
  })

  it("closes when the End card is closed, and the next start is a new sermon", async () => {
    await act(async () => endSermon())
    const card = notice()!
    expect(card.title).toBe("Sermon summary is ready")
    expect(now()).not.toBeNull()
    act(() => {
      island.clearNotice(card.id)
      card.onDismiss!()
    })
    expect(now()).toBeNull()

    const before = useSermonSummaryStore.getState().generation
    await act(async () => listenAgain())
    expect(notice()?.title).not.toBe("Sermon picked up again")
    expect(useSermonSummaryStore.getState().generation).not.toBe(before)
  })

  it("still gives an End card to close it when the sermon has no points to save", async () => {
    useSermonSummaryStore.setState({ paragraphs: [] })
    await act(async () => endSermon())
    const card = notice()!
    expect(card.title).toMatch(/^Sermon ended at \d+ minutes?$/)
    act(() => {
      island.clearNotice(card.id)
      card.onDismiss!()
    })
    expect(now()).toBeNull()
  })

  it("a start inside the window picks the sermon up and says so", async () => {
    await act(async () => endSermon())
    const before = useSermonSummaryStore.getState().generation
    await act(async () => listenAgain())
    expect(now()).toBeNull()
    expect(useSermonSummaryStore.getState().generation).toBe(before)
    expect(notice()).toMatchObject({ title: "Sermon picked up again" })
  })
})

describe("asking to sign in", () => {
  beforeEach(() => useCloudStore.setState({ phase: "signedOut", email: null, account: null }))

  it.each(["signedOut", "signingIn"] as const)(
    "promises no summary on the phone, before End or after it (%s)",
    async (phase) => {
      useCloudStore.setState({ phase })
      useSermonSummaryStore.setState({ paragraphs: [] })
      expect(currentSermon().after_end).toBe("timer")
      sermon.toggle()
      await endSermon()
      expect(currentSermon().banner).toMatchObject({
        title: expect.stringMatching(/^Sermon ended at/),
        detail: "Resume sermon works for 10 minutes.",
      })
    },
  )

  it("says the timer carries on, not the summary, when the sermon is picked up again", async () => {
    await endSermon()
    await listenAgain()
    expect(notice()).toMatchObject({
      title: "Sermon picked up again",
      detail: expect.stringMatching(/^The timer carries on from/),
    })
  })

  it("asks once a sermon, with Sign in as the primary and Timer only beside it", async () => {
    manyWords()
    await vi.advanceTimersByTimeAsync(70 * SEC)
    expect(notice()).toMatchObject({
      title: "Sign in for a sermon summary",
      action: { label: "Sign in", primary: true },
      alt: { label: "Timer only" },
    })
    island.clearNotice(notice()!.id)
    await vi.advanceTimersByTimeAsync(3 * MIN)
    expect(notice()?.title).not.toBe("Sign in for a sermon summary")
  })

  it("goes by itself, since the desk is dim while it is up, and the mark still offers Sign in", async () => {
    manyWords()
    await vi.advanceTimersByTimeAsync(70 * SEC)
    expect(notice()?.title).toBe("Sign in for a sermon summary")
    await vi.advanceTimersByTimeAsync(21 * SEC)
    expect(notice()?.title).not.toBe("Sign in for a sermon summary")
    showSummaryProblem("signedOut")
    expect(island.get().errors).toMatchObject([
      { title: "Signed out of Hark Cloud", action: { label: "Sign in" } },
    ])
  })

  it("Timer only turns summaries off for good", async () => {
    manyWords()
    await vi.advanceTimersByTimeAsync(70 * SEC)
    const card = notice()
    expect(card?.title).toBe("Sign in for a sermon summary")
    card!.alt!.run()
    expect(useSettingsStore.getState().summariesEnabled).toBe(false)
  })
})

describe("minutes running low", () => {
  it("says so once a sermon, however many rewrites follow", async () => {
    cloud.minutesLeft = 5
    await sermon.refresh()
    expect(notice()).toMatchObject({ title: "5 minutes of summaries left this month" })
    island.clearNotice(notice()!.id)

    segment("more words arrive")
    await sermon.refresh()
    expect(cloud.sent).toBe(2)
    expect(notice()?.title).not.toBe("5 minutes of summaries left this month")
  })

  it("says for your church on a church plan", async () => {
    useCloudStore.setState({
      account: {
        ...freeAccount(),
        church: { id: "c1", name: "Grace Chapel", role: "owner" },
        plan: { kind: "active", period_end: null, renews: true },
      },
    })
    cloud.minutesLeft = 5
    await sermon.refresh()
    expect(notice()?.title).toMatch(/^5 minutes of summaries left for your church$/)
  })

  it("stays quiet with plenty left", async () => {
    cloud.minutesLeft = 6
    await sermon.refresh()
    expect(notice()?.title ?? "").not.toMatch(/left/)
  })
})

describe("a long sermon", () => {
  it("asks at three hours whether the service is over", async () => {
    await vi.advanceTimersByTimeAsync(LONG_SERMON_MS - SEC)
    expect(notice()?.title).not.toBe("The sermon has run for 3 hours")
    await vi.advanceTimersByTimeAsync(2 * SEC)
    expect(notice()).toMatchObject({
      title: "The sermon has run for 3 hours",
      action: { label: "End sermon" },
    })
  })
})
