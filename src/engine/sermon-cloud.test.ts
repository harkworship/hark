import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { minutesLeftOf, useCloudStore } from "@/stores/cloud-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import { island } from "./island"
import { accountOf, GRACE, noonOn } from "@/test/cloud-account"
import { sermon, startSermonLoop } from "./sermon"

type Reply = { title: string; points: string[]; minutes_left: number | null }
const cloud = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  calls: [] as string[],
  reply: null as unknown,
  error: null as unknown,
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { request?: Record<string, unknown> }) => {
    cloud.calls.push(cmd)
    if (cmd === "cloud_summarize") {
      cloud.requests.push(args!.request!)
      return cloud.error ? Promise.reject(cloud.error) : Promise.resolve(cloud.reply)
    }
    if (cmd === "cloud_sign_in") return new Promise(() => {})
    return Promise.resolve(null)
  },
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

const SEC = 1000
let stop: () => void

const good = (over: Partial<Reply> = {}): Reply => ({
  title: "Grace alone",
  points: ["Grace comes first."],
  minutes_left: 41,
  ...over,
})
const fail = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  message: `server said ${kind}`,
  resets_at: null,
  ...extra,
})

function preaching() {
  useSermonSummaryStore.setState({ enabled: true })
  useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connected" })
  for (const [i, timestamp] of [0, 10_000, 20_000].entries()) {
    useTranscriptStore.getState().addSegment({
      id: `s${i}`,
      text: "word ".repeat(70),
      is_final: true,
      confidence: 1,
      words: [],
      timestamp,
    })
  }
}

const summary = () => useSermonSummaryStore.getState()
const shown = () => [...island.get().errors, island.get().notice].filter((n) => n !== null)

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  island.reset()
  cloud.requests.length = 0
  cloud.calls.length = 0
  cloud.reply = good()
  cloud.error = null
  useCloudStore.setState({ phase: "signedIn", email: "ama@example.org", account: accountOf() })
  useUiStore.setState({ keyPrompt: null })
  useDetectionStore.setState({ heardAt: {} })
  useSermonSummaryStore.setState({ enabled: false })
  summary().reset()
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
  vi.useRealTimers()
})

describe("a rewrite on Hark Cloud", () => {
  it("sends the sermon's words, time, id and the operator's edits", async () => {
    useDetectionStore.setState({ heardAt: { "John 3:16": 1_000_100, "Psalm 23:1": 1_000_200 } })
    preaching()
    summary().applyResult("One\n\nTwo\n\nThree", ["One", "Two", "Three"], 0, 1, "Earlier title")
    summary().editPoint(0, "One", "One, mine")
    summary().dropPoint(1, "Two")
    await sermon.refresh()

    expect(cloud.requests).toHaveLength(1)
    expect(cloud.requests[0]).toMatchObject({
      sermon_id: summary().sermonId,
      spoken_seconds: 20,
      heard: ["John 3:16", "Psalm 23:1"],
      title: "Earlier title",
      points: ["One, mine", "Three"],
      kept: ["One, mine"],
      removed: ["Two"],
    })
    expect(String(cloud.requests[0]!.transcript)).toContain("word word")
    expect(summary().sermonId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("shows the points and title, and notes the minutes left", async () => {
    cloud.reply = good({ minutes_left: 41 })
    preaching()
    await sermon.refresh()
    expect(summary()).toMatchObject({
      paragraphs: ["Grace comes first."],
      title: "Grace alone",
      status: "idle",
      capped: false,
    })
    expect(minutesLeftOf(useCloudStore.getState().account)).toBe(41)
  })

  it("lets a rewrite finish on the church it started for, when the church changes meanwhile", async () => {
    cloud.reply = good({ minutes_left: 41 })
    preaching()
    const other = { ...GRACE, id: "6f1c4e1e-0000-4000-8000-000000000009", name: "Hope Hall" }
    const before = accountOf().summaries.used_minutes
    const pending = sermon.refresh()
    // The operator switches church while the call is out.
    useCloudStore.setState({
      account: accountOf({ church: other, churches: [GRACE, other] }),
    })
    await pending
    expect(summary().paragraphs).toEqual(["Grace comes first."])
    // The reply was about the old church, so the new church's count is not touched.
    expect(useCloudStore.getState().account?.summaries.used_minutes).toBe(before)
  })

  it("keeps the same sermon id across rewrites, and gives a new sermon its own", async () => {
    preaching()
    await sermon.refresh()
    await sermon.refresh()
    expect(cloud.requests[1]!.sermon_id).toBe(cloud.requests[0]!.sermon_id)
    const first = summary().sermonId
    summary().reset()
    expect(summary().sermonId).not.toBe(first)
  })
})

describe("what the island says when Hark Cloud says no", () => {
  const titles = () => shown().map((n) => n.title)

  it("signs out on unauthorized, with Sign in on the notice", async () => {
    cloud.error = fail("unauthorized")
    preaching()
    await sermon.refresh()
    expect(useCloudStore.getState().phase).toBe("signedOut")
    expect(titles()).toEqual(["Signed out of Hark Cloud"])
    expect(shown()[0]!.action?.label).toBe("Sign in")
    // The notice asks, so the dialog stays shut.
    expect(useUiStore.getState().keyPrompt).toBeNull()
    expect(summary().status).toBe("idle")
    shown()[0]!.action!.run()
    expect(cloud.calls).toContain("cloud_sign_in")
  })

  it("says the free hour is used, with the day it comes back, and stops asking", async () => {
    cloud.error = fail("free_hour_used", { resets_at: noonOn(2026, 12, 1) })
    preaching()
    await sermon.refresh()
    expect(shown()[0]).toMatchObject({
      title: "This month's free hour of summaries is used",
      detail: expect.stringContaining("It comes back on 1 December."),
    })
    expect(summary()).toMatchObject({ capped: true, status: "idle", errorMessage: null })

    await vi.advanceTimersByTimeAsync(5 * 60 * SEC)
    expect(cloud.requests).toHaveLength(1)
  })

  it("gives the server's words alone when it gives no day, since a pause has no month", async () => {
    cloud.error = fail("allowance_used")
    preaching()
    await sermon.refresh()
    expect(shown()[0]).toMatchObject({
      title: "Summaries have stopped for your church",
      detail: "server said allowance_used",
    })
    expect(summary().capped).toBe(true)
  })

  it("passes on the server's words when it pauses a church", async () => {
    const paused =
      "Summaries are paused for this church while we check its use. Write to support and we'll sort it out."
    cloud.error = fail("allowance_used", { message: paused, resets_at: noonOn(2026, 12, 20) })
    preaching()
    await sermon.refresh()
    expect(shown()[0]).toMatchObject({
      title: "Summaries have stopped for your church",
      detail: `${paused} It comes back on 20 December.`,
    })
    expect(summary().capped).toBe(true)
  })

  it("warns once a sermon has had all it can have, and stops asking", async () => {
    cloud.error = fail("sermon_cap")
    preaching()
    await sermon.refresh()
    expect(shown()[0]).toMatchObject({
      title: "The summary has reached its limit for one sermon",
    })
    expect(summary().capped).toBe(true)
    await vi.advanceTimersByTimeAsync(5 * 60 * SEC)
    expect(cloud.requests).toHaveLength(1)
  })

  it("lets Try again past a cap, and clears it when the rewrite works", async () => {
    cloud.error = fail("sermon_cap")
    preaching()
    await sermon.refresh()
    expect(summary().capped).toBe(true)

    cloud.error = null
    await sermon.refresh()
    expect(cloud.requests).toHaveLength(2)
    expect(summary()).toMatchObject({ capped: false, paragraphs: ["Grace comes first."] })
  })

  it("says nothing when Hark Cloud is busy, and tries again after a minute", async () => {
    cloud.error = fail("busy")
    preaching()
    await sermon.refresh()
    expect(shown()).toHaveLength(0)
    expect(summary()).toMatchObject({ status: "idle", errorMessage: null, capped: false })

    cloud.error = null
    await vi.advanceTimersByTimeAsync(64 * SEC)
    expect(cloud.requests.length).toBeGreaterThan(1)
    expect(summary().paragraphs).toEqual(["Grace comes first."])
  })

  it.each([
    ["offline", "Check the internet connection"],
    ["too_long", "too long for one summary"],
    ["upstream", "couldn't write the summary"],
    ["bad_reply", "couldn't read"],
    ["refused", "wouldn't write this summary"],
    ["bad_request", "had a problem with the summary"],
    ["internal", "had a problem with the summary"],
  ])("says %s in plain words, offers Retry and keeps the last points", async (kind, words) => {
    cloud.error = fail(kind)
    preaching()
    summary().applyResult("Old.", ["Old."], 1, 1)
    await sermon.refresh()
    expect(shown()).toHaveLength(1)
    expect(shown()[0]).toMatchObject({
      title: "Sermon summary isn't updating",
      detail: expect.stringContaining(words),
    })
    expect(shown()[0]!.action?.label).toBe("Retry")
    expect(summary()).toMatchObject({ status: "error", paragraphs: ["Old."] })
  })

  it("names nobody but Hark Cloud", async () => {
    for (const kind of ["offline", "upstream", "bad_reply", "refused", "free_hour_used"]) {
      island.reset()
      cloud.error = fail(kind)
      preaching()
      await sermon.refresh()
      const said = JSON.stringify(shown())
      expect(said).not.toMatch(/claude|anthropic|openai|haiku|sonnet/i)
    }
  })
})

describe("while signed out", () => {
  beforeEach(() => useCloudStore.setState({ phase: "signedOut", email: null, account: null }))

  it("opens the sign-in prompt once when Sermon is turned on, and never calls Hark Cloud", async () => {
    sermon.toggle()
    expect(useUiStore.getState().keyPrompt).toBe("cloud")

    useUiStore.setState({ keyPrompt: null })
    preaching()
    await vi.advanceTimersByTimeAsync(60 * SEC)
    expect(useUiStore.getState().keyPrompt).toBeNull()
    expect(cloud.requests).toHaveLength(0)
    expect(summary().status).not.toBe("updating")
  })

  it("asks once a sermon when the words arrive with Sermon already on, and again on Try again", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(useUiStore.getState().keyPrompt).toBe("cloud")
    useUiStore.setState({ keyPrompt: null })
    await vi.advanceTimersByTimeAsync(60 * SEC)
    expect(useUiStore.getState().keyPrompt).toBeNull()

    await sermon.refresh()
    expect(useUiStore.getState().keyPrompt).toBe("cloud")
    expect(cloud.requests).toHaveLength(0)
  })

  it("does not ask while a sign-in is already open in the browser", async () => {
    useCloudStore.setState({ phase: "signingIn" })
    preaching()
    await sermon.refresh()
    expect(useUiStore.getState().keyPrompt).toBeNull()
    expect(cloud.requests).toHaveLength(0)
  })
})

describe("with Sermon summaries turned off", () => {
  beforeEach(() => useSettingsStore.setState({ summariesEnabled: false }))
  afterEach(() => useSettingsStore.setState({ summariesEnabled: true }))

  it("never calls Hark Cloud while the words arrive", async () => {
    preaching()
    await vi.advanceTimersByTimeAsync(60 * SEC)
    await sermon.refresh()
    expect(cloud.requests).toHaveLength(0)
  })

  it("never asks to sign in, signed out, when Sermon goes on or the words arrive", async () => {
    useCloudStore.setState({ phase: "signedOut", email: null, account: null })
    sermon.toggle()
    expect(useUiStore.getState().keyPrompt).toBeNull()
    preaching()
    await vi.advanceTimersByTimeAsync(60 * SEC)
    expect(useUiStore.getState().keyPrompt).toBeNull()
    expect(cloud.requests).toHaveLength(0)
  })

  it("still turns Sermon on and off", () => {
    sermon.toggle()
    expect(summary().enabled).toBe(true)
    sermon.toggle()
    expect(summary().enabled).toBe(false)
  })
})

describe("the summary problems the chip reads", () => {
  it("keeps the first busy time across busy replies and clears it on a good one", async () => {
    cloud.error = fail("busy")
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    const first = summary().busySince
    expect(first).not.toBeNull()
    await vi.advanceTimersByTimeAsync(70 * SEC)
    expect(summary().busySince).toBe(first)
    cloud.error = null
    await vi.advanceTimersByTimeAsync(70 * SEC)
    expect(summary().busySince).toBeNull()
    expect(summary().cloudProblem).toBeNull()
  })

  it("notes the free hour used", async () => {
    cloud.error = fail("free_hour_used")
    preaching()
    await vi.advanceTimersByTimeAsync(4 * SEC)
    expect(summary().cloudProblem?.kind).toBe("free_hour_used")
  })
})
