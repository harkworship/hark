import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { HEARD_MS, island, MAX_HEARD, NOT_NOW_MS, SETTLE_MS, STALE_MS, type Heard } from "./island"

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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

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

  it("goes by when Show was pressed, however late a busy computer handles it", () => {
    const a = heard("John 3:16", 1)
    island.hear(a)
    vi.advanceTimersByTime(SETTLE_MS + 300)
    vi.stubGlobal("event", { timeStamp: performance.now() - 500 })
    expect(island.showHeard()).toBe(false)
    vi.unstubAllGlobals()
    expect(island.showHeard()).toBe(true)
    expect(a.show).toHaveBeenCalledOnce()
  })

  it("waits again when a newer lookup swaps the verse on screen for another translation", () => {
    const kjv = heard("John 3:16", 1, { tag: "KJV", text: "For God so loved the world" })
    const niv = heard("John 3:16", 2, { tag: "NIV", text: "For God so loved the world that" })
    island.hear(kjv)
    vi.advanceTimersByTime(SETTLE_MS)
    island.hear(niv)
    // Same key, new words: a press now was meant for the KJV verse.
    expect(island.showHeard()).toBe(false)
    vi.advanceTimersByTime(SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    expect(kjv.show).not.toHaveBeenCalled()
    expect(niv.show).toHaveBeenCalledOnce()
  })

  it("doesn't wait when the verse on screen is heard again with the same words", () => {
    const first = heard("John 3:16", 1, { tag: "KJV", text: "For God so loved the world" })
    island.hear(first)
    vi.advanceTimersByTime(SETTLE_MS)
    island.hear(heard("John 3:16", 2, { tag: "KJV", text: "For God so loved the world" }))
    expect(island.showHeard()).toBe(true)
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

  it("tells screen readers what was heard, what Show takes and where the pager is", () => {
    island.hear(heard("John 3:16", 1))
    expect(island.get().said).toBe("Heard John 3:16")
    island.hear(heard("Romans 8:28", 2, { maybe: true }))
    expect(island.get().said).toBe("Maybe Romans 8:28, queued. Show takes John 3:16")
    island.turn(-1)
    expect(island.get().said).toBe("Maybe Romans 8:28, 1 of 2")
  })

  it("says nothing about an item the cap drops at once", () => {
    for (let seq = 2; seq <= 6; seq++) island.hear(heard(`John 3:${seq}`, seq))
    const said = island.get().said
    island.hear(heard("John 3:1", 1))
    expect(keys()).not.toContain("John 3:1")
    expect(island.get().said).toBe(said)
  })

  it("reads the same item out again after the card closed", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(HEARD_MS)
    expect(island.get().said).toBe("")
    island.hear(heard("John 3:16", 2))
    expect(island.get().said).toBe("Heard John 3:16")
  })

  it("moves on from the item on screen 20 seconds after it was heard, while hits keep coming", () => {
    // A hit every 15 seconds for two minutes.
    for (let seq = 1; seq <= 8; seq++) {
      island.hear(heard(`John 3:${seq}`, seq))
      vi.advanceTimersByTime(15_000)
    }
    // At 120 s: John 3:8 came at 105 s and is the only one heard in the last 20 s.
    expect(keys()).toEqual(["John 3:8"])
    expect(island.get().said).toBe("Heard John 3:8")
  })

  it("moves to the newest item when the one on screen runs out", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(10_000)
    island.hear(heard("Romans 8:28", 2))
    vi.advanceTimersByTime(10_000)
    expect(keys()).toEqual(["Romans 8:28"])
    expect(island.get().page).toBe(0)
    expect(island.get().said).toBe("Heard Romans 8:28")
    // Show waits a moment, since the item on screen just changed.
    expect(island.showHeard()).toBe(false)
    vi.advanceTimersByTime(10_000 - 1)
    expect(keys()).toEqual(["Romans 8:28"])
    vi.advanceTimersByTime(1)
    expect(keys()).toEqual([])
  })

  it("stops the card's time while a dialog hides it", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(15_000)
    island.pauseHeard(true)
    island.hear(heard("Romans 8:28", 2))
    vi.advanceTimersByTime(60_000)
    expect(keys()).toEqual(["Romans 8:28", "John 3:16"])

    island.pauseHeard(false)
    expect(island.get().hidesAt).toBe(Date.now() + 5000)
    vi.advanceTimersByTime(5000)
    // John 3:16 ran out. Romans 8:28 was heard while paused, so its 20 s count from now.
    expect(keys()).toEqual(["Romans 8:28"])
    vi.advanceTimersByTime(HEARD_MS - 5000 - 1)
    expect(keys()).toEqual(["Romans 8:28"])
    vi.advanceTimersByTime(1)
    expect(keys()).toEqual([])
  })

  it("drops items heard over two minutes ago when a long dialog closes", () => {
    const old = heard("John 3:16", 1)
    island.hear(old)
    island.pauseHeard(true)
    vi.advanceTimersByTime(10 * 60_000)
    // Heard while the dialog was open, so it is still recent.
    island.hear(heard("Romans 8:28", 2))
    island.pauseHeard(false)

    expect(keys()).toEqual(["Romans 8:28"])
    expect(island.get().said).toBe("Heard Romans 8:28")
    vi.advanceTimersByTime(SETTLE_MS)
    island.showHeard()
    expect(old.show).not.toHaveBeenCalled()
  })

  it("closes the card when everything on it is over two minutes old", () => {
    island.hear(heard("John 3:16", 1))
    island.pauseHeard(true)
    vi.advanceTimersByTime(STALE_MS + 1)
    island.pauseHeard(false)
    expect(keys()).toEqual([])
    expect(island.get().hidesAt).toBe(0)
  })

  it("keeps an item heard within two minutes, with its time left, when a dialog closes", () => {
    island.hear(heard("John 3:16", 1))
    island.pauseHeard(true)
    vi.advanceTimersByTime(STALE_MS)
    island.pauseHeard(false)
    expect(keys()).toEqual(["John 3:16"])
    expect(island.get().hidesAt).toBe(Date.now() + HEARD_MS)
  })

  it("drops an item that aged out behind the one on screen when Not now picks the next", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(10_000)
    island.hear(heard("Romans 8:28", 2))
    island.turn(-1)
    // John 3:16 was heard 21 s ago. Romans 8:28 has time left from the press.
    vi.advanceTimersByTime(11_000)
    expect(keys()).toEqual(["Romans 8:28", "John 3:16"])

    island.dismissHeard()
    expect(keys()).toEqual([])
    expect(island.get().hidesAt).toBe(0)
  })

  it("keeps a fresh item when Not now drops the one on screen and an aged one", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(10_000)
    island.hear(heard("Romans 8:28", 2))
    island.turn(-1)
    vi.advanceTimersByTime(5000)
    island.hear(heard("Mark 1:1", 3))
    vi.advanceTimersByTime(6000)
    expect(keys()).toEqual(["Mark 1:1", "Romans 8:28", "John 3:16"])
    expect(island.get().page).toBe(1)

    island.dismissHeard()
    expect(keys()).toEqual(["Mark 1:1"])
    expect(island.get().page).toBe(0)
  })

  it("never pages onto an item heard too long ago", () => {
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(10_000)
    island.hear(heard("Romans 8:28", 2))
    island.turn(-1)
    vi.advanceTimersByTime(11_000)

    island.turn(1)
    expect(keys()).toEqual(["Romans 8:28"])
    expect(island.get().page).toBe(0)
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

  it("clears the alarm line once the errors are dismissed, so a repeat is read out", () => {
    const id = island.notify({ tone: "error", title: "Speech provider down" })
    expect(island.get().alarm).toBe("Speech provider down")
    island.clearNotice(id)
    expect(island.get().alarm).toBe("")
    island.notify({ tone: "error", title: "Speech provider down" })
    expect(island.get().alarm).toBe("Speech provider down")
    island.clearErrors()
    expect(island.get().alarm).toBe("")
  })

  it("reads an error out again after it was dismissed while a warning stays up", () => {
    island.notify({ tone: "warn", title: "Slow disk" })
    const id = island.notify({ tone: "error", title: "Could not save" })
    expect(island.get().alarm).toBe("Could not save")
    island.clearNotice(id)
    expect(island.get().notice?.title).toBe("Slow disk")
    expect(island.get().alarm).toBe("")
    island.notify({ tone: "error", title: "Could not save" })
    expect(island.get().alarm).toBe("Could not save")
  })

  it("keeps the alarm line while a warning is still up", () => {
    const id = island.notify({ tone: "error", title: "Could not save" })
    island.notify({ tone: "warn", title: "Slow disk" })
    island.clearNotice(id)
    expect(island.get().alarm).toBe("Slow disk")
    vi.advanceTimersByTime(8000)
    expect(island.get().alarm).toBe("")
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

  it("updates a busy notice in place, keeping its place and its bar, and reads out only what isn't quiet", () => {
    island.notify({
      id: "job",
      tone: "busy",
      title: "Making Easter",
      detail: "Planning",
      progress: null,
    })
    const other = island.notify({ tone: "busy", title: "Importing" })
    expect(island.get().notice?.id).toBe(other)
    const said = island.get().said

    island.notify({
      id: "job",
      tone: "busy",
      title: "Making Easter",
      detail: "Planning, 3 of 8",
      progress: 0.4,
      quiet: true,
    })
    // Still behind the newer one, and nothing new was read out.
    expect(island.get().notice?.id).toBe(other)
    expect(island.get().said).toBe(said)
    island.clearNotice(other)
    expect(island.get().notice).toMatchObject({
      id: "job",
      detail: "Planning, 3 of 8",
      progress: 0.4,
    })

    island.notify({ id: "job", tone: "busy", title: "Making Easter", detail: "Laying out slides" })
    expect(island.get().said).toBe("Making Easter. Laying out slides")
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

  it("lets the caller take down a notice it gave no id, a quiet one and one still in line too", () => {
    const running = island.notify({ tone: "busy", title: "Making Easter", quiet: true })
    const saved = island.notify({ tone: "success", title: "Saved", quiet: true, ms: 0 })
    expect(island.get().notice?.title).toBe("Saved")
    island.clearNotice(saved)
    expect(island.get().notice?.title).toBe("Making Easter")
    island.clearNotice(running)
    expect(island.get().notice).toBeNull()

    const action = { label: "Save", run: () => {} }
    const offer = island.notify({ tone: "info", title: "Summary is ready", action })
    const inLine = island.notify({ tone: "info", title: "Update ready", wait: true })
    island.clearNotice(inLine)
    island.clearNotice(offer)
    expect(island.get().notice).toBeNull()
  })

  it("shows a waiting notice beside an error, which has its own row", () => {
    const error = island.notify({ tone: "error", title: "Mic lost" })
    island.notify({
      tone: "info",
      title: "Offer",
      action: { label: "Save", run: () => {} },
      wait: true,
    })
    expect(island.get().errors[0]?.title).toBe("Mic lost")
    expect(island.get().notice?.title).toBe("Offer")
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

  it("brings back a warning that good news covered, for the time it had left", () => {
    island.notify({ tone: "warn", title: "The laptop is running on battery" })
    vi.advanceTimersByTime(1000)
    island.notify({ tone: "success", title: "Saved" })
    expect(island.get().notice?.title).toBe("Saved")
    vi.advanceTimersByTime(4000)
    expect(island.get().notice?.title).toBe("The laptop is running on battery")
    vi.advanceTimersByTime(6999)
    expect(island.get().notice).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(island.get().notice).toBeNull()
  })

  it("lets a newer warning take the place of an older one for good", () => {
    island.notify({ tone: "warn", title: "Slow disk" })
    island.notify({ tone: "warn", title: "Disk full" })
    vi.advanceTimersByTime(8000)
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
    // The busy one is still running, so it shows again. It is not a second copy.
    expect(island.get().notice).toMatchObject({ tone: "busy", title: "Importing" })
  })

  it.each(["error", "busy"] as const)(
    "brings a waiting Undo back when the short notice over it turns into: %s",
    (tone) => {
      const undo = { label: "Undo", run: () => {} }
      island.notify({ tone: "info", title: "Removed Easter", ms: 20_000, action: undo })
      vi.advanceTimersByTime(1000)
      island.notify({ id: "photo", tone: "info", title: "Adding the photo" })
      vi.advanceTimersByTime(1000)
      island.notify({ id: "photo", tone, title: "The photo" })
      expect(island.get().notice).toMatchObject({ title: "Removed Easter", action: undo })
      expect(island.get()[tone === "error" ? "alarm" : "said"]).toBe("The photo")

      // It has the time it had left, and doesn't come back again after that.
      vi.advanceTimersByTime(18_999)
      expect(island.get().notice?.title).toBe("Removed Easter")
      vi.advanceTimersByTime(1)
      expect(island.get().notice?.title).toBe(tone === "busy" ? "The photo" : undefined)
      island.notify({ tone: "success", title: "Saved" })
      vi.advanceTimersByTime(4000)
      expect(island.get().notice?.title).toBe(tone === "busy" ? "The photo" : undefined)
    },
  )

  it("does not bring back a notice that asked not to requeue, but does bring back an Undo", () => {
    const run = () => {}
    island.notify({
      tone: "info",
      title: "Switched",
      requeue: false,
      action: { label: "Back", run },
    })
    island.notify({ tone: "success", title: "Saved" })
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toBeNull()

    island.notify({ tone: "info", title: "Dropped", ms: 20_000, action: { label: "Undo", run } })
    island.notify({ tone: "success", title: "Saved" })
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toMatchObject({ title: "Dropped" })
  })

  it("replaces a notice without a button even when waiting", () => {
    island.notify({ tone: "info", title: "Saved" })
    island.notify({ tone: "info", title: "Offer", wait: true })
    expect(island.get().notice?.title).toBe("Offer")
  })
})

describe("notice announcements", () => {
  it("reads the same notice out again once it is gone", () => {
    island.notify({ tone: "success", title: "Mic is back" })
    expect(island.get().said).toBe("Mic is back")
    vi.advanceTimersByTime(4000)
    expect(island.get().said).toBe("")
    island.notify({ tone: "success", title: "Mic is back" })
    expect(island.get().said).toBe("Mic is back")
  })

  it("reads the same notice out again while the first is still up", () => {
    island.notify({ tone: "success", title: "Mic is back" })
    vi.advanceTimersByTime(1000)
    // The line is cleared, then the words go back on the next task, so a
    // screen reader hears a change and reads them again.
    island.notify({ tone: "success", title: "Mic is back" })
    expect(island.get().said).toBe("")
    vi.advanceTimersByTime(0)
    expect(island.get().said).toBe("Mic is back")
    vi.advanceTimersByTime(4000)
    expect(island.get().said).toBe("")
  })

  it("reads the same warning out again while the first is still up", () => {
    island.notify({ tone: "warn", title: "Slow disk" })
    island.notify({ tone: "warn", title: "Slow disk" })
    expect(island.get().alarm).toBe("")
    vi.advanceTimersByTime(0)
    expect(island.get().alarm).toBe("Slow disk")
  })

  it("does not put words back once their notice is gone", () => {
    const first = island.notify({ tone: "info", title: "Saved" })
    const again = island.notify({ tone: "info", title: "Saved" })
    expect(first).not.toBe(again)
    island.clearNotice(again)
    vi.advanceTimersByTime(0)
    expect(island.get().said).toBe("")
  })

  it("leaves a newer message on the status line when a notice runs out", () => {
    island.notify({ tone: "success", title: "Mic is back" })
    island.hear(heard("John 3:16", 1))
    vi.advanceTimersByTime(4000)
    expect(island.get().notice).toBeNull()
    expect(island.get().said).toBe("Heard John 3:16")

    const busy = island.notify({ tone: "busy", title: "Importing" })
    island.notify({ tone: "info", title: "Saved" })
    island.clearNotice(busy)
    expect(island.get().said).toBe("Saved")
  })
})

describe("problem", () => {
  it("opens, hides to the status row and clears", () => {
    island.setProblem({
      label: "Mic disconnected",
      title: "Hark can't hear the sermon",
      detail: "",
    })
    expect(island.get().problem?.open).toBe(true)
    island.toggleProblem()
    expect(island.get().problem?.open).toBe(false)
    island.setProblem(null)
    expect(island.get().problem).toBeNull()
  })

  it("reads a lost mic out on its own line, and again if it is lost again", () => {
    const lost = {
      label: "Mic disconnected",
      title: "Hark can't hear the sermon",
      detail: "Check the mic cable.",
    }
    island.setProblem(lost)
    expect(island.get().problemSaid).toBe("Hark can't hear the sermon. Check the mic cable.")
    island.setProblem(null)
    expect(island.get().problemSaid).toBe("")
    island.setProblem(lost)
    expect(island.get().problemSaid).toBe("Hark can't hear the sermon. Check the mic cable.")
    // Lost again while the first is still up: cleared, then read again.
    island.setProblem(lost)
    expect(island.get().problemSaid).toBe("")
    vi.advanceTimersByTime(0)
    expect(island.get().problemSaid).toBe("Hark can't hear the sermon. Check the mic cable.")
  })

  it("keeps a warning up and its alert when the mic comes back with it", () => {
    island.setProblem({
      label: "Mic disconnected",
      title: "Hark can't hear the sermon",
      detail: "Check the mic cable.",
    })
    island.notify({ tone: "warn", title: "Imported 40 hymns. 2 errors" })
    island.fixProblem("Mic is back")
    expect(island.get().problem).toBeNull()
    expect(island.get().notice?.title).toBe("Imported 40 hymns. 2 errors")
    expect(island.get().alarm).toBe("Imported 40 hymns. 2 errors")
    expect(island.get().problemSaid).toBe("Mic is back")
  })

  it("keeps a lost mic and its fix on their line when other notices land in the same turn", () => {
    const lost = {
      label: "Mic disconnected",
      title: "Hark can't hear the sermon",
      detail: "Check the mic cable.",
    }
    island.setProblem(lost)
    island.notify({ tone: "info", title: "Saved" })
    const busy = island.notify({ tone: "busy", title: "Importing" })
    island.clearNotice(busy)
    expect(island.get().problem?.open).toBe(true)
    expect(island.get().problemSaid).toBe("Hark can't hear the sermon. Check the mic cable.")

    island.fixProblem("Mic is back")
    island.notify({ tone: "info", title: "Saved again" })
    expect(island.get().problem).toBeNull()
    expect(island.get().problemSaid).toBe("Mic is back")
    // The fix shows as a notice, but is read out once, on the problem's line.
    expect(island.get().notice?.title).toBe("Saved again")
    vi.advanceTimersByTime(4000)
    island.fixProblem("Mic is back")
    expect(island.get().notice?.title).toBe("Mic is back")
    expect(island.get().said).toBe("")
    expect(island.get().problemSaid).toBe("")
    vi.advanceTimersByTime(0)
    expect(island.get().problemSaid).toBe("Mic is back")
  })
})

describe("notice time", () => {
  it("keeps a notice with ms 0 up until it is cleared", () => {
    const id = island.notify({ tone: "info", title: "Stays", ms: 0 })
    vi.advanceTimersByTime(60 * 60_000)
    expect(island.get().notice?.title).toBe("Stays")
    island.clearNotice(id)
    expect(island.get().notice).toBeNull()
  })

  it("brings a replaced notice with a button back without reading it out again", () => {
    const run = () => {}
    island.notify({ tone: "info", title: "Dropped", action: { label: "Undo", run } })
    island.notify({ tone: "success", title: "Saved" })
    vi.advanceTimersByTime(0)
    island.clearNotice(island.get().notice!.id)
    vi.advanceTimersByTime(0)
    expect(island.get().notice?.title).toBe("Dropped")
    expect(island.get().said).toBe("")
  })
})

describe("service clock", () => {
  it("starts again when listening was off for longer than a sermon waits to resume", () => {
    vi.setSystemTime(1000)
    island.startService()
    island.stopService()
    vi.setSystemTime(1000 + RESUME_WITHIN_MS)
    island.startService()
    expect(island.get().serviceStart).toBe(1000)
    island.stopService()
    vi.setSystemTime(1000 + 2 * RESUME_WITHIN_MS + 1)
    island.startService()
    expect(island.get().serviceStart).toBe(1000 + 2 * RESUME_WITHIN_MS + 1)
  })

  it("counts the gap from the first stop, and not while it runs", () => {
    vi.setSystemTime(1000)
    island.startService()
    island.stopService()
    vi.setSystemTime(1000 + RESUME_WITHIN_MS - 1)
    island.stopService()
    vi.setSystemTime(1000 + RESUME_WITHIN_MS + 1)
    island.startService()
    expect(island.get().serviceStart).toBe(1000 + RESUME_WITHIN_MS + 1)
  })

  it("starts once", () => {
    vi.setSystemTime(1000)
    island.startService()
    vi.setSystemTime(5000)
    island.startService()
    expect(island.get().serviceStart).toBe(1000)
  })
})
