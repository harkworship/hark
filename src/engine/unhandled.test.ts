// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { island } from "./island"
import { startUnhandledWatch } from "./unhandled"

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "error").mockImplementation(() => {})
  island.reset()
  stop = startUnhandledWatch()
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** What the window hears when a promise fails and nobody caught it. */
const uncaught = (reason: unknown) =>
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }))

/** What the window hears when code throws outside a promise. */
const thrown = (error: unknown) => window.dispatchEvent(new ErrorEvent("error", { error }))

describe("a failure nobody caught", () => {
  it("is said, with its reason", () => {
    uncaught(new Error("the disk is gone"))
    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: "Something in Hark didn't finish",
      detail: "If it was the last thing you pressed, try it again. (the disk is gone)",
    })
  })

  it("is said when it was thrown in a key press or an event from the backend", () => {
    thrown(new Error("no such slide"))
    expect(island.get().notice?.detail).toContain("(no such slide)")

    // Vitest fails the run on an error nothing listens for.
    window.addEventListener("error", () => {}, { once: true })
    island.reset()
    stop()
    thrown(new Error("late"))
    expect(island.get().notice).toBeNull()
  })

  it("is not said for a resize the browser puts off a frame, which carries no error", () => {
    thrown(null)
    expect(island.get().notice).toBeNull()
  })

  it("is said once a minute when it repeats, and another one is said at once", () => {
    uncaught("timer failed")
    island.reset()
    vi.advanceTimersByTime(59_999)
    uncaught("timer failed")
    expect(island.get().notice).toBeNull()
    uncaught("another")
    expect(island.get().notice?.detail).toContain("(another)")
    island.reset()
    vi.advanceTimersByTime(1)
    uncaught("timer failed")
    expect(island.get().notice?.detail).toContain("(timer failed)")
  })

  it("is not said for a video that was taken down before it played, or after the watch stops", () => {
    uncaught(new DOMException("The play() request was interrupted", "AbortError"))
    stop()
    uncaught("late")
    expect(island.get().notice).toBeNull()
  })
})
