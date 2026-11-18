import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { elapsedMs, isRunning } from "@/lib/sermon-timer"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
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

const time = () => elapsedMs(sermonTimer.get(), Date.now())

describe("sermon timer", () => {
  it("starts when Sermon is turned on", () => {
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(true)
    vi.advanceTimersByTime(3 * MIN)
    expect(time()).toBe(3 * MIN)
  })

  it("keeps counting when Sermon goes off, and leaves a paused timer alone when it comes back", () => {
    useSermonSummaryStore.setState({ enabled: true })
    vi.advanceTimersByTime(MIN)
    useSermonSummaryStore.setState({ enabled: false })
    expect(isRunning(sermonTimer.get())).toBe(true)

    sermonTimer.pause()
    useSermonSummaryStore.setState({ enabled: true })
    expect(isRunning(sermonTimer.get())).toBe(false)
    expect(time()).toBe(MIN)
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
