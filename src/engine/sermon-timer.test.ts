// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isRunning } from "@/lib/sermon-timer"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { notify } from "./notify"
import { sermonTimer, startSermonTimerLink, subscribeSermonClock } from "./sermon-timer"

const MIN = 60_000
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  sermonTimer.reset()
  useSermonSummaryStore.setState({ enabled: false })
  stop = startSermonTimerLink()
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

const time = () => sermonTimer.elapsed()

describe("sermon timer", () => {
  it("starts when Sermon is turned on", () => {
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(3 * MIN)
    expect(time()).toBe(3 * MIN)
  })

  it("pauses when Sermon goes off and resumes when it is back within ten minutes", () => {
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(MIN)
    useSermonSummaryStore.setState({ enabled: false })
    expect(isRunning(sermonTimer.get())).toBe(false)
    vi.advanceTimersByTime(9 * MIN)
    expect(time()).toBe(MIN)

    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(MIN)
    expect(time()).toBe(2 * MIN)
  })

  it("starts a new count after a long gap, such as a second service, with Undo", () => {
    const info = vi.spyOn(notify, "info")
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(40 * MIN)
    useSermonSummaryStore.setState({ enabled: false })
    vi.advanceTimersByTime(60 * MIN)

    useSermonSummaryStore.setState({ enabled: true })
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
    useSermonSummaryStore.setState({ enabled: true })
    expect(time()).toBe(30 * MIN)
    expect(isRunning(sermonTimer.get())).toBe(true)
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
