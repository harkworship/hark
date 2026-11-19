import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { elapsed, HEARD_MS, island, type Heard } from "./island"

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
    island.turn(1)
    expect(island.get().page).toBe(1)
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

  it("does not page past either end", () => {
    island.hear(heard("John 3:16", 1))
    island.turn(-1)
    island.turn(1)
    expect(island.get().page).toBe(0)
  })
})

describe("notices", () => {
  it("replaces the older notice and clears itself", () => {
    island.notify({ tone: "info", title: "Saved" })
    island.notify({ tone: "error", title: "Could not save", detail: "Disk full" })
    expect(island.get().notice?.title).toBe("Could not save")
    vi.advanceTimersByTime(9999)
    expect(island.get().notice).not.toBeNull()
    vi.advanceTimersByTime(1)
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

  it("lets a waiting notice go behind one with a button, then gives it its full time", () => {
    const run = () => {}
    island.notify({ tone: "info", title: "Offer", action: { label: "Save", run }, ms: 20_000 })
    island.notify({
      tone: "info",
      title: "Undo",
      action: { label: "Undo", run },
      ms: 20_000,
      wait: true,
    })
    expect(island.get().notice?.title).toBe("Offer")
    vi.advanceTimersByTime(20_000)
    expect(island.get().notice?.title).toBe("Undo")
    vi.advanceTimersByTime(19_999)
    expect(island.get().notice?.title).toBe("Undo")
    vi.advanceTimersByTime(1)
    expect(island.get().notice).toBeNull()
  })

  it("shows the waiting notice when the one up is cleared, and drops a waiting one that is cleared", () => {
    const run = () => {}
    const offer = island.notify({ tone: "info", title: "Offer", action: { label: "Save", run } })
    const undo = island.notify({
      tone: "info",
      title: "Undo",
      action: { label: "Undo", run },
      wait: true,
    })
    island.notify({ tone: "info", title: "Later", wait: true })
    island.clearNotice(undo)
    island.clearNotice(offer)
    expect(island.get().notice?.title).toBe("Later")
  })

  it("lets a waiting notice go behind an error, then shows it when the error is dismissed", () => {
    const error = island.notify({ tone: "error", title: "Mic lost" })
    island.notify({
      tone: "info",
      title: "Offer",
      action: { label: "Save", run: () => {} },
      wait: true,
    })
    expect(island.get().notice?.title).toBe("Mic lost")
    island.clearNotice(error)
    expect(island.get().notice?.title).toBe("Offer")
  })

  it("brings back a notice with a button that a newer one replaced, with the time it had left", () => {
    const run = () => {}
    // Save and the timer's Undo go up together. Save is pressed, so Undo shows.
    const offer = island.notify({
      tone: "info",
      title: "Offer",
      action: { label: "Save", run },
      ms: 20_000,
    })
    island.notify({
      tone: "info",
      title: "Undo",
      action: { label: "Undo", run },
      ms: 20_000,
      wait: true,
    })
    island.clearNotice(offer)
    expect(island.get().notice?.title).toBe("Undo")
    vi.advanceTimersByTime(5000)

    // The write lands quickly. Its confirmation shows, then Undo comes back.
    island.notify({ tone: "success", title: "Summary saved" })
    expect(island.get().notice?.title).toBe("Summary saved")
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toMatchObject({ title: "Undo", action: { label: "Undo" } })
    vi.advanceTimersByTime(14_999)
    expect(island.get().notice?.title).toBe("Undo")
    vi.advanceTimersByTime(1)
    expect(island.get().notice).toBeNull()
  })

  it("does not bring back a notice that a newer one with its id replaced, or a busy one", () => {
    const run = () => {}
    island.notify({ id: "drop", tone: "info", title: "Dropped", action: { label: "Undo", run } })
    island.notify({
      id: "drop",
      tone: "info",
      title: "Dropped again",
      action: { label: "Undo", run },
    })
    island.notify({ tone: "success", title: "Saved" })
    vi.advanceTimersByTime(4000)
    expect(island.get().notice?.title).toBe("Dropped again")
    island.clearNotice("drop")
    expect(island.get().notice).toBeNull()

    island.notify({ tone: "busy", title: "Importing" })
    island.notify({ tone: "success", title: "Imported" })
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toBeNull()
  })

  it("replaces a notice without a button even when waiting", () => {
    island.notify({ tone: "info", title: "Saved" })
    island.notify({ tone: "info", title: "Offer", wait: true })
    expect(island.get().notice?.title).toBe("Offer")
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
