import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { elapsed, HEARD_MS, island, MAX_HEARD, NOT_NOW_MS, SETTLE_MS, type Heard } from "./island"

function heard(key: string, seq: number, extra?: Partial<Heard>): Heard {
  return {
    key,
    seq,
    kind: "verse",
    title: key,
    text: "",
    preview: vi.fn(),
    show: vi.fn(),
    ...extra,
  }
}

const keys = () => island.get().heard.map((h) => h.key)

beforeEach(() => {
  vi.useFakeTimers()
  island.reset()
})

afterEach(() => vi.useRealTimers())

describe("heard queue", () => {
  it("keeps the newest batch first, even when an older one arrives late", () => {
    island.hear(heard("John 3:17", 2))
    island.hear(heard("John 3:16", 1))
    island.hear(heard("Romans 8:28", 3))
    expect(keys()).toEqual(["Romans 8:28", "John 3:17", "John 3:16"])
  })

  it("moves an item heard again instead of listing it twice", () => {
    island.hear(heard("John 3:16", 1))
    island.hear(heard("Romans 8:28", 2))
    island.hear(heard("John 3:16", 3))
    expect(keys()).toEqual(["John 3:16", "Romans 8:28"])
  })

  it("hides the card 20 seconds after the last thing heard or pressed", () => {
    island.hear(heard("John 3:16", 1))
    island.hear(heard("Romans 8:28", 2))
    vi.advanceTimersByTime(HEARD_MS - 1000)
    island.turn(-1)
    expect(island.get().page).toBe(0)
    vi.advanceTimersByTime(HEARD_MS - 1000)
    expect(keys()).toHaveLength(2)
    vi.advanceTimersByTime(1000)
    expect(keys()).toEqual([])
    expect(island.get().hidesAt).toBe(0)
  })

  it("previews, shows or drops only the item on screen", () => {
    const a = heard("John 3:16", 1)
    const b = heard("Romans 8:28", 2)
    island.hear(a)
    island.hear(b)
    island.turn(1)
    expect(island.previewHeard()).toBe(true)
    expect(a.preview).toHaveBeenCalledOnce()
    expect(b.preview).not.toHaveBeenCalled()
    expect(keys()).toEqual(["Romans 8:28"])

    island.dismissHeard()
    expect(keys()).toEqual([])
    expect(island.showHeard()).toBe(false)
    expect(b.show).not.toHaveBeenCalled()
  })

  it("keeps the item on screen when something newer is heard, and only the count goes up", () => {
    island.hear(heard("John 3:16", 1))
    island.hear(heard("Romans 8:28", 2))
    expect(keys()).toEqual(["Romans 8:28", "John 3:16"])
    expect(island.get().heard[island.get().page]?.key).toBe("John 3:16")
  })

  it("ignores Show for a moment after the item on screen changes", () => {
    const a = heard("John 3:16", 1)
    const b = heard("Romans 8:28", 2)
    island.hear(a)
    island.hear(b)
    expect(island.showHeard()).toBe(false)
    vi.advanceTimersByTime(SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    expect(a.show).toHaveBeenCalledOnce()
    // Romans 8:28 just came on screen, so a second press right away does nothing.
    expect(island.showHeard()).toBe(false)
    expect(b.show).not.toHaveBeenCalled()
    // Hearing something newer doesn't change what is on screen, so it doesn't wait.
    vi.advanceTimersByTime(SETTLE_MS)
    island.hear(heard("Mark 1:1", 3))
    expect(island.showHeard()).toBe(true)
    expect(b.show).toHaveBeenCalledOnce()
  })

  it("keeps an item the operator said Not now to off the card for a minute", () => {
    island.hear(heard("John 3:16", 1))
    island.dismissHeard()
    island.hear(heard("John 3:16", 2))
    expect(keys()).toEqual([])
    vi.advanceTimersByTime(NOT_NOW_MS)
    island.hear(heard("John 3:16", 3))
    expect(keys()).toEqual(["John 3:16"])
  })

  it("offers at most five items, keeping the one on screen", () => {
    for (let seq = 1; seq <= 7; seq++) island.hear(heard(`John 3:${seq}`, seq))
    expect(MAX_HEARD).toBe(5)
    expect(keys()).toEqual(["John 3:7", "John 3:6", "John 3:5", "John 3:4", "John 3:1"])
    expect(island.get().heard[island.get().page]?.key).toBe("John 3:1")
  })

  it("tells screen readers what was heard and where the pager is", () => {
    island.hear(heard("John 3:16", 1))
    expect(island.get().said).toBe("Heard John 3:16")
    island.hear(heard("Romans 8:28", 2, { maybe: true }))
    expect(island.get().said).toBe("Maybe Romans 8:28")
    island.turn(-1)
    expect(island.get().said).toBe("Maybe Romans 8:28, 1 of 2")
  })

  it("does not page past either end", () => {
    island.hear(heard("John 3:16", 1))
    island.turn(-1)
    island.turn(1)
    expect(island.get().page).toBe(0)
  })
})

describe("notices", () => {
  it("replaces the older short notice and clears itself", () => {
    island.notify({ tone: "info", title: "Saved" })
    island.notify({ tone: "warn", title: "Slow disk" })
    expect(island.get().notice?.title).toBe("Slow disk")
    vi.advanceTimersByTime(7999)
    expect(island.get().notice).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(island.get().notice).toBeNull()
  })

  it("keeps every error until it is dismissed, beside the short notices", () => {
    const disk = island.notify({ tone: "error", title: "Could not save", detail: "Disk full" })
    island.notify({ tone: "error", title: "Speech provider down" })
    island.notify({ tone: "info", title: "Saved" })
    expect(island.get().alarm).toBe("Speech provider down")
    expect(island.get().said).toBe("Saved")
    vi.advanceTimersByTime(60_000)
    expect(island.get().notice).toBeNull()
    expect(island.get().errors.map((n) => n.title)).toEqual([
      "Speech provider down",
      "Could not save",
    ])

    // The same error again moves up instead of piling on.
    island.notify({ tone: "error", title: "Could not save", detail: "Disk full" })
    expect(island.get().errors.map((n) => n.title)).toEqual([
      "Could not save",
      "Speech provider down",
    ])

    island.clearNotice(disk)
    expect(island.get().errors).toHaveLength(2)
    island.clearNotice(island.get().errors[0]!.id)
    expect(island.get().errors.map((n) => n.title)).toEqual(["Speech provider down"])
    island.clearErrors()
    expect(island.get().errors).toEqual([])
  })

  it("shows a busy notice again once a short notice over it is gone", () => {
    const busy = island.notify({ tone: "busy", title: "Importing" })
    island.notify({ tone: "success", title: "Saved" })
    expect(island.get().notice?.title).toBe("Saved")
    vi.advanceTimersByTime(4000)
    expect(island.get().notice?.id).toBe(busy)
    island.clearNotice(busy)
    expect(island.get().notice).toBeNull()
  })

  it("keeps a busy notice until it is done, and done never clears a newer one", () => {
    const busy = island.notify({ tone: "busy", title: "Importing" })
    vi.advanceTimersByTime(60_000)
    expect(island.get().notice?.id).toBe(busy)
    island.notify({ tone: "success", title: "Imported" })
    island.clearNotice(busy)
    expect(island.get().notice?.title).toBe("Imported")
  })
})

describe("problem", () => {
  it("opens, hides to the status row and clears", () => {
    island.setProblem({ title: "Hark can't hear the sermon", detail: "" })
    expect(island.get().problem?.open).toBe(true)
    island.toggleProblem()
    expect(island.get().problem?.open).toBe(false)
    island.setProblem(null)
    expect(island.get().problem).toBeNull()
  })
})

describe("service clock", () => {
  it("starts once and reads as minutes, then hours", () => {
    vi.setSystemTime(1000)
    island.startService()
    vi.setSystemTime(5000)
    island.startService()
    expect(island.get().serviceStart).toBe(1000)
    expect(elapsed(42 * 60_000 + 17_000)).toBe("42:17")
    expect(elapsed(3600_000 + 5 * 60_000 + 3000)).toBe("1:05:03")
    expect(elapsed(-5)).toBe("0:00")
  })
})
