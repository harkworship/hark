import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { island } from "./island"
import { ENDED_BANNER_MS, sermonBlock, watchSermon, type SermonFacts } from "./remote-sermon"
import { sermonTimer } from "./sermon-timer"

const facts = (over: Partial<SermonFacts> = {}): SermonFacts => ({
  on: false,
  transcribing: false,
  connected: false,
  sourceLost: false,
  micProblem: false,
  didntStart: false,
  summariesOn: true,
  autoSave: false,
  begun: true,
  signedOut: false,
  accountOffline: false,
  cloudProblem: null,
  busySince: null,
  resume: null,
  elapsedMs: 0,
  running: false,
  now: 1_000_000,
  ...over,
})
const running = {
  on: true,
  transcribing: true,
  connected: true,
  elapsedMs: 2_050_900,
  running: true,
}

describe("the Sermon block a phone reads", () => {
  it("is plain while off, with no timer", () => {
    expect(sermonBlock(facts())).toEqual({ on: false, hearing: false, after_end: "ask" })
  })

  it("hears by the island button's rule", () => {
    expect(sermonBlock(facts(running)).hearing).toBe(true)
    expect(sermonBlock(facts({ ...running, connected: false })).hearing).toBe(false)
    expect(sermonBlock(facts({ ...running, transcribing: false })).hearing).toBe(false)
    expect(sermonBlock(facts({ ...running, sourceLost: true })).hearing).toBe(false)
    expect(sermonBlock(facts({ transcribing: true, connected: true })).hearing).toBe(false)
  })

  it("carries the timer in whole seconds while on", () => {
    expect(sermonBlock(facts(running)).timer).toEqual({ elapsed: 2050, running: true })
    expect(sermonBlock(facts({ ...running, running: false })).timer).toEqual({
      elapsed: 2050,
      running: false,
    })
  })

  it("says what End does from the summary settings", () => {
    expect(sermonBlock(facts({ summariesOn: false })).after_end).toBe("timer")
    expect(sermonBlock(facts({ autoSave: true })).after_end).toBe("save")
    expect(sermonBlock(facts()).after_end).toBe("ask")
  })

  it("offers Resume only while off, with the minutes", () => {
    const resume = { minutes: 34, stoppedAt: 1_000_000 - 60_000 }
    expect(sermonBlock(facts({ resume })).resume).toEqual({ minutes: 34 })
    expect(sermonBlock(facts({ ...running, resume })).resume).toBeUndefined()
  })

  it("says Sermon ended for twenty seconds, then drops it while Resume stays", () => {
    const stoppedAt = 1_000_000
    const at = (ms: number, summariesOn = true) =>
      sermonBlock(facts({ summariesOn, resume: { minutes: 34, stoppedAt }, now: stoppedAt + ms }))
    expect(at(1000).banner).toEqual({
      title: "Sermon ended at 34 minutes",
      detail: "The computer is writing the summary. Resume sermon works for 10 minutes.",
      tone: "info",
    })
    expect(at(1000, false).banner!.detail).toBe("Resume sermon works for 10 minutes.")
    expect(at(ENDED_BANNER_MS).banner).toBeUndefined()
    expect(at(ENDED_BANNER_MS).resume).toEqual({ minutes: 34 })
  })

  it("never says a summary is being written when none can be", () => {
    const resume = { minutes: 34, stoppedAt: 1_000_000 }
    const ended = (over: Partial<SermonFacts>) =>
      sermonBlock(facts({ resume, ...over })).banner!.detail
    const only = "Resume sermon works for 10 minutes."
    expect(ended({ signedOut: true })).toBe(only)
    expect(ended({ cloudProblem: "free_hour_used" })).toBe(only)
    expect(ended({ cloudProblem: "allowance_used" })).toBe(only)
    expect(ended({ accountOffline: true })).toBe(only)
    // Ended before there were words enough for one.
    expect(ended({ begun: false })).toBe(only)
  })

  it("says End only ends the timer when there is no summary and none can be written", () => {
    const end = (over: Partial<SermonFacts>) =>
      sermonBlock(facts({ ...running, autoSave: true, ...over })).after_end
    expect(end({ signedOut: true, begun: false })).toBe("timer")
    expect(end({ cloudProblem: "free_hour_used", begun: false })).toBe("timer")
    // The part written before the trouble is still saved.
    expect(end({ cloudProblem: "free_hour_used" })).toBe("save")
    // Early in a sermon the summary is still to come.
    expect(end({ begun: false })).toBe("save")
  })

  it("drops the ended banner when the resume window closes early", () => {
    expect(sermonBlock(facts({ resume: null })).banner).toBeUndefined()
  })

  it("says Sermon didn't start, in amber, until a start goes through", () => {
    const b = sermonBlock(facts({ didntStart: true })).banner!
    expect(b.title).toBe("Sermon didn't start")
    expect(b.tone).toBe("problem")
    expect(b.detail).toContain("The computer says why")
    expect(sermonBlock(facts({ didntStart: false })).banner).toBeUndefined()
  })

  it("sends a mic problem to the computer and keeps it above summary news", () => {
    const b = sermonBlock(facts({ ...running, micProblem: true, signedOut: true })).banner!
    expect(b).toMatchObject({ title: "Hark can't hear the sermon", tone: "problem" })
    expect(b.detail).toContain("Fix the mic on the computer")
    // Signed out, no summary is waiting for the mic.
    expect(b.detail).not.toContain("summary")
    const signedIn = sermonBlock(facts({ ...running, micProblem: true })).banner!
    expect(signedIn.detail).toContain("the summary waits for the mic")
  })

  it("draws asks and news grey and cloud trouble amber, each while it lasts", () => {
    const tone = (over: Partial<SermonFacts>) => sermonBlock(facts({ ...running, ...over })).banner
    expect(tone({ signedOut: true })).toMatchObject({ tone: "info" })
    expect(tone({ cloudProblem: "free_hour_used" })).toMatchObject({ tone: "info" })
    expect(tone({ cloudProblem: "allowance_used" })).toMatchObject({ tone: "info" })
    expect(tone({ cloudProblem: "offline" })).toMatchObject({
      title: "Sermon summary isn't updating",
      tone: "problem",
    })
    expect(tone({ accountOffline: true })).toMatchObject({ tone: "problem" })
    expect(tone({})).toBeUndefined()
  })

  it("waits three minutes of busy replies before saying so", () => {
    const busy = (ago: number) =>
      sermonBlock(facts({ ...running, busySince: 1_000_000 - ago })).banner
    expect(busy(179_000)).toBeUndefined()
    expect(busy(180_000)).toMatchObject({ title: "Sermon summary is waiting", tone: "problem" })
  })

  it("has no summary banner with summaries off", () => {
    expect(
      sermonBlock(facts({ ...running, summariesOn: false, signedOut: true })).banner,
    ).toBeUndefined()
  })
})

describe("telling the phones about Sermon", () => {
  const push = vi.fn()
  let stop = () => {}
  beforeEach(() => {
    vi.useFakeTimers()
    push.mockClear()
  })
  afterEach(() => {
    stop()
    sermonTimer.reset()
    useSermonSummaryStore.setState({ enabled: false })
    useSettingsStore.setState({ summaryFolder: "" })
    vi.useRealTimers()
  })

  it("sends a timer that was already running every ten seconds", () => {
    useSermonSummaryStore.setState({ enabled: true })
    sermonTimer.start()
    stop = watchSermon(push)
    expect(push).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_000)
    expect(push).toHaveBeenCalledTimes(3)

    stop()
    vi.advanceTimersByTime(30_000)
    expect(push).toHaveBeenCalledTimes(3)
  })

  it("sends a new summary folder, which changes what End says, and no other setting", () => {
    stop = watchSermon(push)
    useSettingsStore.setState({ gain: 1.3 })
    expect(push).not.toHaveBeenCalled()
    useSettingsStore.setState({ summaryFolder: "/sermons" })
    expect(push).toHaveBeenCalledTimes(1)
  })

  it("sends a sign-out and a lost connection, which change the phone's banner", () => {
    const cloud = useCloudStore.getState()
    onTestFinished(() => useCloudStore.setState(cloud, true))
    useCloudStore.setState({ phase: "signedIn", offline: false })
    stop = watchSermon(push)
    useCloudStore.setState({ offline: true })
    expect(push).toHaveBeenCalledTimes(1)
    useCloudStore.setState({ phase: "signedOut", offline: false })
    expect(push).toHaveBeenCalledTimes(2)
  })

  it("sends a notice in the island while it watches, and none once stopped", () => {
    onTestFinished(() => island.reset())
    stop = watchSermon(push)
    island.notify({ tone: "error", title: "The mic was unplugged" })
    expect(push).toHaveBeenCalled()

    stop()
    push.mockClear()
    island.notify({ tone: "error", title: "The microphone is busy" })
    expect(push).not.toHaveBeenCalled()
  })
})
