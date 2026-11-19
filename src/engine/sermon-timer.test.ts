// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isRunning } from "@/lib/sermon-timer"
import { useAudioStore } from "@/stores/audio-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "./island"
import { notify } from "./notify"
import { startSermonLoop } from "./sermon"
import { sermonTimer, subscribeSermonClock } from "./sermon-timer"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }))
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn() }))

const MIN = 60_000
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  island.reset()
  sermonTimer.reset()
  useSermonSummaryStore.setState({ enabled: false })
  useSermonSummaryStore.getState().reset()
  useTranscriptStore.setState({
    isTranscribing: false,
    connectionStatus: "disconnected",
    segments: [],
  })
  useAudioStore.setState({ sourceLost: false })
  stop = startSermonLoop()
})

afterEach(() => {
  stop()
  useSermonSummaryStore.setState({ enabled: false })
  useTranscriptStore.setState({ isTranscribing: false })
  vi.useRealTimers()
})

const time = () => sermonTimer.elapsed()
/** Listening starts and connects, or stops. */
const listen = (on: boolean) =>
  useTranscriptStore.setState({
    isTranscribing: on,
    connectionStatus: on ? "connected" : "disconnected",
  })
/** The Sermon toggle: it turns on, then listening starts, or it turns off, then listening stops. */
const sermonOn = (on: boolean) => {
  useSermonSummaryStore.setState({ enabled: on })
  listen(on)
}

describe("sermon timer", () => {
  it("starts once Sermon is on and the service is heard", () => {
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(false)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(3 * MIN)
    expect(time()).toBe(3 * MIN)
  })

  it("pauses when Sermon goes off and resumes when it is back within ten minutes", () => {
    sermonOn(true)
    vi.advanceTimersByTime(MIN)
    sermonOn(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(9 * MIN)
    expect(time()).toBe(MIN)

    sermonOn(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(2 * MIN)
  })

  it("starts a new count after a long gap, such as a second service, with Undo", () => {
    const info = vi.spyOn(notify, "info")
    sermonOn(true)
    vi.advanceTimersByTime(40 * MIN)
    sermonOn(false)
    vi.advanceTimersByTime(60 * MIN)

    sermonOn(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(0)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)

    const [title, options] = info.mock.calls.at(-1)!
    expect(title).toBe("Sermon timer started again")
    expect(options?.detail).toBe("It had 40:00 from before.")
    // Up for 20 seconds, as long as the summary's save offer.
    expect(options?.ms).toBe(20_000)
    // Undo gives back the 40 minutes and the count keeps running.
    options!.action!.run()
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(41 * MIN)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(42 * MIN)
    info.mockRestore()
  })

  it("starts a new count with the summary when listening stops and starts again later, Sermon on", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    listen(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(11 * MIN)

    listen(true)
    // The summary started a new sermon, and so did the timer.
    expect(useSermonSummaryStore.getState().paragraphs).toEqual([])
    expect(time()).toBe(0)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)
  })

  it("carries on with the summary after a short stop, without counting the gap", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("First half.", ["First half."], 0, 1)
    vi.advanceTimersByTime(20 * MIN)
    listen(false)
    vi.advanceTimersByTime(2 * MIN)
    listen(true)
    expect(useSermonSummaryStore.getState().paragraphs).toEqual(["First half."])
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(21 * MIN)
  })

  it("keeps counting the same sermon when Sermon goes off and on while listening carries on", () => {
    // Listening was started by hand, so Sermon off leaves it running.
    listen(true)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(10 * MIN)
    useSermonSummaryStore.setState({ enabled: false })
    vi.advanceTimersByTime(15 * MIN)
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(11 * MIN)
  })

  it("shows the save offer and the timer's Undo in turn when both go up at once", () => {
    sermonOn(true)
    useSermonSummaryStore.getState().applyResult("Old point.", ["Old point."], 0, 1)
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(false)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(11 * MIN)
    expect(island.get().notice).toBeNull()

    sermonOn(true)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(19_000)
    expect(island.get().notice?.title).toBe("Sermon summary is ready")
    vi.advanceTimersByTime(1000)
    // The Undo gets its own 20 seconds once the offer is done.
    expect(island.get().notice).toMatchObject({
      title: "Sermon timer started again",
      action: { label: "Undo" },
    })
    vi.advanceTimersByTime(19_000)
    expect(island.get().notice?.title).toBe("Sermon timer started again")
    vi.advanceTimersByTime(1000)
    expect(island.get().notice).toBeNull()
  })

  it("keeps counting true time when the system clock is changed", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(10 * MIN)
    // A time sync or a hand change sets the clock back an hour, then on two.
    vi.setSystemTime(Date.now() - 60 * MIN)
    expect(time()).toBe(10 * MIN)
    vi.advanceTimersByTime(MIN)
    vi.setSystemTime(Date.now() + 120 * MIN)
    expect(time()).toBe(11 * MIN)
  })

  it("leaves a clock the operator started by hand running", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(30 * MIN)
    sermonOn(true)
    expect(time()).toBe(30 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(true)
  })

  it("keeps a clock started by hand running when listening stops", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(5 * MIN)
    sermonOn(true)
    vi.advanceTimersByTime(5 * MIN)
    listen(false)
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(5 * MIN)
    expect(time()).toBe(15 * MIN)
  })

  it("pauses only a count it started, and leaves one paused by hand until a new sermon", () => {
    sermonOn(true)
    vi.advanceTimersByTime(5 * MIN)
    listen(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(true)

    // Paused by hand: a short drop and return does not start it again.
    sermonTimer.pause()
    listen(false)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(5 * MIN)

    // A new sermon starts a count of its own, which the loop holds again.
    listen(false)
    vi.advanceTimersByTime(11 * MIN)
    listen(true)
    expect(isRunning(sermonTimer.get())).toBe(true)
    expect(time()).toBe(0)
    listen(false)
    expect(isRunning(sermonTimer.get())).toBe(false)
  })

  it("counts only once the service connects with the mic heard", () => {
    useSermonSummaryStore.setState({ enabled: true })
    useAudioStore.setState({ sourceLost: true })
    // The start replied, but the mic can't open and the provider is not connected.
    useTranscriptStore.setState({ isTranscribing: true, connectionStatus: "connecting" })
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)
    useTranscriptStore.setState({ connectionStatus: "connected" })
    vi.advanceTimersByTime(MIN)
    expect(isRunning(sermonTimer.get())).toBe(false)

    useAudioStore.setState({ sourceLost: false })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(MIN)
  })

  it("pauses while the mic is lost and resumes on the same sermon when it comes back", () => {
    const info = vi.spyOn(notify, "info")
    sermonOn(true)
    const generation = useSermonSummaryStore.getState().generation
    vi.advanceTimersByTime(10 * MIN)
    useAudioStore.setState({ sourceLost: true })
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(15 * MIN)
    useAudioStore.setState({ sourceLost: false })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(11 * MIN)
    expect(useSermonSummaryStore.getState().generation).toBe(generation)
    expect(info).not.toHaveBeenCalledWith("Sermon timer started again", expect.anything())

    // A dropped provider connection pauses it the same way.
    useTranscriptStore.setState({ connectionStatus: "error" })
    expect(isRunning(sermonTimer.get())).toBe(false)
    useTranscriptStore.setState({ connectionStatus: "connected" })
    expect(isRunning(sermonTimer.get())).toBe(true)
    info.mockRestore()
  })

  it("pauses, resumes and resets", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(2 * MIN)
    sermonTimer.toggle()
    vi.advanceTimersByTime(10 * MIN)
    expect(time()).toBe(2 * MIN)
    sermonTimer.toggle()
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(3 * MIN)

    sermonTimer.reset()
    expect(time()).toBe(0)
    expect(isRunning(sermonTimer.get())).toBe(false)
  })

  it("puts a reset clock back on Undo, still running", () => {
    sermonTimer.start()
    vi.advanceTimersByTime(5 * MIN)
    const was = sermonTimer.get()
    sermonTimer.reset()
    vi.advanceTimersByTime(MIN)
    sermonTimer.restore(was)
    expect(time()).toBe(6 * MIN)
  })

  it("tells listeners only when the clock really changes", () => {
    const heard = vi.fn()
    const off = subscribeSermonClock(heard)
    sermonTimer.pause()
    sermonTimer.start()
    sermonTimer.start()
    off()
    sermonTimer.pause()
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
