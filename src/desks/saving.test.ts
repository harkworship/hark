// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

const { saved, last, apply, set, save, load, close } = vi.hoisted(() => {
  const saved = new Map<string, unknown>()
  const last = new Map<string, number>()
  /**
   * A set as it lands, in arrival order. set_saved_value drops a value at or
   * below the last order number written to its key, and answers with the
   * number the key holds. A plain store set has no number and always writes.
   */
  const apply = (k: string, v: unknown, order?: number): number | undefined => {
    if (order !== undefined) {
      const held = last.get(k) ?? -Infinity
      if (order <= held) return held
      last.set(k, order)
    }
    saved.set(k, v)
    return order
  }
  return {
    saved,
    last,
    apply,
    set: vi.fn(
      (k: string, v: unknown, order?: number): Promise<number | undefined> =>
        Promise.resolve(apply(k, v, order)),
    ),
    save: vi.fn(() => Promise.resolve()),
    load: vi.fn(),
    close: { handler: null as null | (() => Promise<void>) },
  }
})
// desks.json parses, so the check before the store opens passes.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, a: { key: string; value: unknown; order: number }) =>
    cmd === "set_saved_value"
      ? set(a.key, a.value, a.order)
      : // Hark answers with the last number it holds for the key.
        Promise.resolve(cmd === "saved_order" ? (last.get(a.key) ?? 0) : undefined),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: load.mockImplementation(() =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(saved.get(k)),
      set: (k: string, v: unknown) => set(k, v),
      save,
      length: () => Promise.resolve(saved.size),
      close: () => Promise.resolve(),
    }),
  ),
}))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: (h: () => Promise<void>) => {
      close.handler = h
      return Promise.resolve(() => {
        close.handler = null
      })
    },
  }),
}))

import { island } from "@/engine/island"
import { desks, flushDesks, hydrateDesks, startDeskSaving } from "./store"

interface Saved {
  desks: { name: string }[]
  activeId: string
}
const one = () => saved.get("saved") as Saved
const savedNames = () => one().desks.map((d) => d.name)

describe("saving desks as the window goes", () => {
  let stop: () => void

  // Start from desks the file holds, as on most launches.
  beforeAll(() => {
    saved.set("saved", { desks: desks.get().desks, activeId: "main" })
    return hydrateDesks()
  })

  beforeEach(() => {
    vi.useFakeTimers()
    desks.reset()
    saved.clear()
    last.clear()
    save.mockClear()
    set.mockClear()
    stop = startDeskSaving()
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it("saves a change made just before the window closes, before it closes", async () => {
    desks.rename("main", "Front")
    expect(save).not.toHaveBeenCalled()

    await close.handler!()
    expect(save).toHaveBeenCalledTimes(1)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])

    // The waiting timer was dropped, so the change is not saved twice.
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("saves an edit when Quit comes right after Done", async () => {
    // Quit in the macOS menu closes the main window (src-tauri/src/quit.rs),
    // so it reaches the page as this close request.
    desks.switchTo("sermon")
    desks.startEdit()
    desks.removePiece("heard")
    desks.finishEdit()
    expect(save).not.toHaveBeenCalled()

    await close.handler!()
    const sermon = (saved.get("saved") as { desks: { id: string; pieces: object }[] }).desks.find(
      (d) => d.id === "sermon",
    )!
    expect(sermon.pieces).not.toHaveProperty("heard")
    expect(one().activeId).toBe("sermon")
  })

  it("hands the store the desks on a reload before the page can go", () => {
    desks.switchTo("sermon")
    desks.rename("sermon", "Talk")
    window.dispatchEvent(new Event("beforeunload"))
    // No await: the calls left inside the event, as one snapshot.
    expect(one().activeId).toBe("sermon")
    expect(savedNames()).toEqual(["Main", "Worship", "Talk"])
    expect(save).toHaveBeenCalledTimes(1)
    // Hark writes the store itself after a set, so the write does not need the page.
    // The plugin's own auto save would empty the file first.
    expect(load).toHaveBeenCalledWith("desks.json", expect.objectContaining({ autoSave: false }))
  })

  it("hands each change to the store at once, so an exit the page never hears of keeps it", () => {
    // Quit from the Dock or a logout ends Hark without a close request
    // (src-tauri/src/quit.rs). The store plugin saves what it holds then.
    desks.rename("main", "Front")
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
    desks.switchTo("sermon")
    expect(one().activeId).toBe("sermon")
    // The page's own save still waits for a pause.
    expect(save).not.toHaveBeenCalled()
  })

  it("hands back the desk that a save in flight is replacing, on a reload", async () => {
    await flushDesks()
    save.mockClear()
    let finish = () => {}
    save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    desks.switchTo("worship")
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)

    // Back to Main, the desk the file had before that save, then a reload.
    desks.switchTo("main")
    window.dispatchEvent(new Event("beforeunload"))
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(one().activeId).toBe("main")
  })

  it("saves a change made during a slow close save before the window closes", async () => {
    let finish = () => {}
    save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    desks.rename("main", "Front")
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)

    let closed = false
    void close.handler!().then(() => (closed = true))
    await vi.advanceTimersByTimeAsync(0)
    // The operator renames again while the first save is still on disk.
    desks.rename("worship", "Songs")
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(closed).toBe(true)
    expect(savedNames()).toEqual(["Front", "Songs", "Sermon"])
    expect(save).toHaveBeenCalledTimes(2)
    // Nothing is left on the timer.
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(2)
  })

  // A set that lands only when the test says so, in the order it lands.
  function holdNextSet() {
    let land = () => {}
    set.mockImplementationOnce(
      (k: string, v: unknown, order?: number) =>
        new Promise<number | undefined>((r) => (land = () => r(apply(k, v, order)))),
    )
    return () => land()
  }

  it("drops an earlier set that lands after a later one", async () => {
    const land = holdNextSet()
    desks.rename("main", "Front")
    desks.rename("worship", "Songs")
    expect(savedNames()).toEqual(["Front", "Songs", "Sermon"])
    // The first set lands last. The store keeps the newer desks.
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(savedNames()).toEqual(["Front", "Songs", "Sermon"])

    let onDisk: string[] = []
    save.mockImplementationOnce(() => {
      onDisk = savedNames()
      return Promise.resolve()
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(onDisk).toEqual(["Front", "Songs", "Sermon"])
  })

  it("keeps the desk you came back to when the set for the one left behind lands last", async () => {
    expect(await flushDesks()).toBe("saved")
    save.mockClear()
    // Main, Worship, Main, with Worship's set slow.
    const land = holdNextSet()
    desks.switchTo("worship")
    desks.switchTo("main")
    // The save does not wait on the slow set.
    expect(await flushDesks()).toBe("saved")
    expect(one().activeId).toBe("main")
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(one().activeId).toBe("main")
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("saves without waiting on a set that never lands", async () => {
    set.mockImplementationOnce(() => new Promise<number | undefined>(() => {}))
    desks.rename("main", "Front")
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
  })

  it("does not count a save as the last word when a change comes during it", async () => {
    expect(await flushDesks()).toBe("saved")
    save.mockClear()
    desks.rename("main", "Front")
    let finish = () => {}
    save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    let result: string | null = null
    void flushDesks().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(1)

    // While that save is on disk: Worship, with a slow set.
    const land = holdNextSet()
    desks.switchTo("worship")
    finish()
    await vi.advanceTimersByTimeAsync(0)
    // Saved again, with Worship, before the flush says so.
    expect(result).toBe("saved")
    expect(save).toHaveBeenCalledTimes(2)
    expect(one().activeId).toBe("worship")
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(one().activeId).toBe("worship")
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
  })

  it("saves again when the desk comes back during a save", async () => {
    expect(await flushDesks()).toBe("saved")
    desks.rename("main", "Front")
    await vi.advanceTimersByTimeAsync(0)
    save.mockClear()
    let finish = () => {}
    save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    let result: string | null = null
    void flushDesks().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(1)

    // While that save is on disk: Worship, then Main again. Main's set went
    // out after the save's own, so the save is not the last word.
    desks.switchTo("worship")
    await vi.advanceTimersByTimeAsync(0)
    desks.switchTo("main")
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBe("saved")
    expect(one().activeId).toBe("main")
    expect(save).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it("keeps the reloaded page's desks when a set from before the reload lands last", async () => {
    expect(await flushDesks()).toBe("saved")
    // Sol's run: a slow set for Worship, rename Worship, go to Sermon, reload.
    const land = holdNextSet()
    desks.switchTo("worship")
    desks.rename("worship", "Songs")
    desks.switchTo("sermon")
    window.dispatchEvent(new Event("beforeunload"))
    stop()
    expect(savedNames()).toEqual(["Main", "Songs", "Sermon"])

    // The reloaded page, a minute on: a fresh store module that loads what
    // the store holds. Its clock starts later than the old page's.
    await vi.advanceTimersByTimeAsync(60_000)
    vi.resetModules()
    const next = await import("./store")
    await next.hydrateDesks()
    expect(next.desks.get().activeId).toBe("sermon")
    next.desks.switchTo("main")
    expect(one().activeId).toBe("main")

    // The set from before the reload lands now, after both.
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(savedNames()).toEqual(["Main", "Songs", "Sermon"])
    expect(one().activeId).toBe("main")
    stop = startDeskSaving()
  })

  it("saves on a reloaded page when the old page's last set lands after it opened", async () => {
    expect(await flushDesks()).toBe("saved")
    stop()
    vi.resetModules()
    const next = await import("./store")
    await next.hydrateDesks()
    stop = next.startDeskSaving()
    // Hark holds the last number until it quits. The clock was set back an
    // hour before the reload, and the old page's last set, numbered from the
    // old clock, lands after this page read Hark's number. So this page's
    // first set is dropped and has to number past it and go again.
    // Past the number Hark holds too, which an earlier test can have raised.
    const ahead =
      Math.max(last.get("saved") ?? 0, performance.timeOrigin + performance.now()) + 3_600_000
    last.set("saved", ahead)

    set.mockClear()
    next.desks.rename("main", "Front")
    // The dropped set goes again on its own, with a number past it, before
    // any flush sends the desks.
    await vi.advanceTimersByTimeAsync(0)
    expect(set).toHaveBeenCalledTimes(2)
    expect(last.get("saved")).toBeGreaterThan(ahead)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
    expect(await next.flushDesks()).toBe("saved")
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
    // Later changes number past it too, without another drop.
    set.mockClear()
    next.desks.switchTo("sermon")
    expect(one().activeId).toBe("sermon")
    expect(set).toHaveBeenCalledTimes(1)
    expect(last.get("saved")).toBeGreaterThan(ahead)
  })

  it("sends a save's own set again when a higher number lands just before it", async () => {
    expect(await flushDesks()).toBe("saved")
    desks.rename("main", "Front")
    // The change's own set is in. Then a set from an older page, numbered
    // from a clock that was ahead, lands before the save sets the desks again.
    // Past the change's own number too, which an earlier test can have raised.
    const ahead =
      Math.max(last.get("saved")!, performance.timeOrigin + performance.now()) + 3_600_000
    last.set("saved", ahead)
    set.mockClear()
    expect(await flushDesks()).toBe("saved")
    expect(set).toHaveBeenCalledTimes(2)
    expect(last.get("saved")).toBeGreaterThan(ahead)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
  })

  it("keeps a change sent as a reloaded page reloads again, when its clock is behind", async () => {
    expect(await flushDesks()).toBe("saved")
    stop()
    const ahead = performance.timeOrigin + performance.now() + 3_600_000
    last.set("saved", ahead)
    vi.resetModules()
    const next = await import("./store")
    await next.hydrateDesks()
    stop = next.startDeskSaving()

    // The first set this page sends goes out as it reloads. It has no time
    // to hear back and send again, so it has to get in the first time.
    set.mockClear()
    next.desks.rename("main", "Front")
    window.dispatchEvent(new Event("beforeunload"))
    expect(set).toHaveBeenCalledTimes(1)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
    expect(last.get("saved")).toBeGreaterThan(ahead)
  })

  it("keeps a set that Hark reads back one step high", async () => {
    expect(await flushDesks()).toBe("saved")
    // serde_json without float_roundtrip can parse a number with a fraction
    // one step high. It writes the value, then answers with that misread
    // number, which looks like a higher save. It reads a whole number exactly.
    const step = (n: number) => {
      const bits = new BigInt64Array(new Float64Array([n]).buffer)
      bits[0]! += 1n
      return new Float64Array(bits.buffer)[0]!
    }
    set.mockImplementation((k: string, v: unknown, order?: number) => {
      const read = order === undefined || Number.isInteger(order) ? order : step(order)
      return Promise.resolve(apply(k, v, read))
    })
    try {
      island.reset()
      for (const name of ["Front", "Back", "Side", "Top"]) {
        set.mockClear()
        desks.rename("main", name)
        expect(await flushDesks()).toBe("saved")
        // One set for the change and one for the save. Each got in the first
        // time, so neither was sent again.
        expect(set).toHaveBeenCalledTimes(2)
      }
      expect(savedNames()).toEqual(["Top", "Worship", "Sermon"])
      expect(island.get().notice).toBeNull()
    } finally {
      set.mockImplementation((k: string, v: unknown, order?: number) =>
        Promise.resolve(apply(k, v, order)),
      )
    }
  })

  it("numbers every set with a whole number", async () => {
    // Hark parses the number as f64. A whole number below 2^53 reads back exact.
    const sent = () => set.mock.calls.map((c) => c[2])
    // A real clock has a fraction of a millisecond; the fake one does not.
    const now = performance.now()
    let tick = 0
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now + ++tick + 0.37)
    onTestFinished(() => clock.mockRestore())
    desks.rename("main", "Front")
    desks.switchTo("sermon")
    expect(await flushDesks()).toBe("saved")
    // A drop for a number with a fraction, and a reload that starts from it.
    // Past anything an earlier test left, so the drop and the resend happen.
    const ahead = Math.max(last.get("saved") ?? 0, performance.timeOrigin + performance.now())
    last.set("saved", Math.floor(ahead) + 3_600_000.5)
    desks.rename("main", "Back")
    expect(await flushDesks()).toBe("saved")
    stop()
    last.set("saved", (last.get("saved") ?? 0) + 0.25)
    vi.resetModules()
    const next = await import("./store")
    await next.hydrateDesks()
    stop = next.startDeskSaving()
    next.desks.rename("main", "Side")
    next.desks.switchTo("main")
    expect(await next.flushDesks()).toBe("saved")
    expect(savedNames()).toEqual(["Side", "Worship", "Sermon"])
    // A first launch, with no save number kept, numbers from the clock.
    stop()
    last.delete("saved")
    vi.resetModules()
    const first = await import("./store")
    await first.hydrateDesks()
    stop = first.startDeskSaving()
    first.desks.rename("main", "Top")
    expect(await first.flushDesks()).toBe("saved")
    expect(sent().length).toBeGreaterThan(5)
    for (const order of sent()) expect(Number.isInteger(order), String(order)).toBe(true)
  })

  it("does not say saved when every set is dropped for a higher number", async () => {
    expect(await flushDesks()).toBe("saved")
    // Something keeps writing past whatever number this page sends.
    set.mockImplementation((_k: string, _v: unknown, order?: number) =>
      Promise.resolve((order ?? 0) + 1),
    )
    try {
      desks.rename("main", "Front")
      expect(await flushDesks()).toBe("failed")
      expect(island.get().notice).toMatchObject({ tone: "warn", title: "Desks were not saved" })
      expect(savedNames()).toEqual(["Main", "Worship", "Sermon"])
    } finally {
      set.mockImplementation((k: string, v: unknown, order?: number) =>
        Promise.resolve(apply(k, v, order)),
      )
    }
  })

  it("tries a failed save once more after 5 seconds, and takes the warning down when it works", async () => {
    island.reset()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await flushDesks()).toBe("saved")
    save.mockRejectedValueOnce(new Error("disk busy"))
    desks.rename("main", "Front")
    expect(await flushDesks()).toBe("failed")
    expect(island.get().notice?.title).toBe("Desks were not saved")

    await vi.advanceTimersByTimeAsync(4999)
    expect(island.get().notice?.title).toBe("Desks were not saved")
    await vi.advanceTimersByTimeAsync(1)
    expect(island.get().notice?.title).not.toBe("Desks were not saved")
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
  })

  it("keeps the warning, and retries only once, when the retry fails too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await flushDesks()).toBe("saved")
    save.mockRejectedValue(new Error("disk gone"))
    try {
      desks.rename("main", "Front")
      expect(await flushDesks()).toBe("failed")
      const before = save.mock.calls.length
      await vi.advanceTimersByTimeAsync(5000)
      expect(save.mock.calls.length).toBe(before + 1)
      expect(island.get().notice?.title).toBe("Desks were not saved")
      await vi.advanceTimersByTimeAsync(60_000)
      expect(save.mock.calls.length).toBe(before + 1)
      // Nothing retries now, so the warning does not leave on its own.
      expect(island.get().notice?.title).toBe("Desks were not saved")
    } finally {
      save.mockReset()
      save.mockImplementation(() => Promise.resolve())
    }
  })

  it("hands the store the desks again on a reload after a set failed", async () => {
    set.mockImplementationOnce(() => Promise.reject<number | undefined>(new Error("store busy")))
    desks.rename("main", "Front")
    await vi.advanceTimersByTimeAsync(0)
    expect(saved.get("saved")).toBeUndefined()

    window.dispatchEvent(new Event("beforeunload"))
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
  })

  it("stops watching when the engine stops", async () => {
    stop()
    desks.rename("main", "Front")
    window.dispatchEvent(new Event("beforeunload"))
    await vi.advanceTimersByTimeAsync(0)
    expect(close.handler).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it("does not hold the window open when the disk never answers", async () => {
    // A fresh store module, so the save that never settles holds up only its
    // own saves and not those of the tests after it.
    stop()
    saved.set("saved", { desks: desks.get().desks, activeId: "main" })
    vi.resetModules()
    const next = await import("./store")
    await next.hydrateDesks()
    stop = next.startDeskSaving()
    save.mockImplementationOnce(() => new Promise(() => {}))
    next.desks.rename("main", "Front")
    let closed = false
    void close.handler!().then(() => (closed = true))
    await vi.advanceTimersByTimeAsync(1999)
    expect(closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(closed).toBe(true)
  })
})
