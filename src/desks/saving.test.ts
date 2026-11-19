// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { saved, set, save, load, close } = vi.hoisted(() => {
  const saved = new Map<string, unknown>()
  return {
    saved,
    set: vi.fn((k: string, v: unknown): Promise<void> => Promise.resolve(void saved.set(k, v))),
    save: vi.fn(() => Promise.resolve()),
    load: vi.fn(),
    close: { handler: null as null | (() => Promise<void>) },
  }
})
// desks.json parses, so the check before the store opens passes.
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve() }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: load.mockImplementation(() =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(saved.get(k)),
      set,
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
    // The store saves itself after a set, so the write does not need the page.
    expect(load).toHaveBeenCalledWith("desks.json", expect.objectContaining({ autoSave: 100 }))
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

  it("saves the latest desks when an earlier set lands after a later one", async () => {
    let land = () => {}
    set.mockImplementationOnce(
      (k: string, v: unknown) => new Promise<void>((r) => (land = () => r(void saved.set(k, v)))),
    )
    desks.rename("main", "Front")
    desks.rename("worship", "Songs")
    expect(savedNames()).toEqual(["Front", "Songs", "Sermon"])
    // The first set lands last, so the store holds the older desks.
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])

    let onDisk: string[] = []
    save.mockImplementationOnce(() => {
      onDisk = savedNames()
      return Promise.resolve()
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(onDisk).toEqual(["Front", "Songs", "Sermon"])
  })

  // A set that lands only when the test says so.
  function holdNextSet() {
    let land = () => {}
    set.mockImplementationOnce(
      (k: string, v: unknown) => new Promise<void>((r) => (land = () => r(void saved.set(k, v)))),
    )
    return () => land()
  }

  it("corrects the store when the set for a desk left behind lands last", async () => {
    expect(await flushDesks()).toBe("saved")
    save.mockClear()
    // Main, Worship, Main, with Worship's set slow.
    const land = holdNextSet()
    desks.switchTo("worship")
    desks.switchTo("main")
    expect(one().activeId).toBe("main")

    let result: string | null = null
    void flushDesks().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(0)
    // Worship could still land over Main, so the flush is not done.
    expect(result).toBeNull()
    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBe("saved")
    expect(one().activeId).toBe("main")
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("waits for sets sent while it waits on an earlier one before it saves", async () => {
    expect(await flushDesks()).toBe("saved")
    save.mockClear()
    // Worship with a slow set, and a flush that waits on it.
    const landWorship = holdNextSet()
    desks.switchTo("worship")
    let result: string | null = null
    void flushDesks().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(0)
    expect(save).not.toHaveBeenCalled()

    // During that wait: Sermon with a slow set, then back to Main.
    const landSermon = holdNextSet()
    desks.switchTo("sermon")
    desks.switchTo("main")
    landWorship()
    await vi.advanceTimersByTimeAsync(0)
    // Sermon could still land over Main, so the flush is not done.
    expect(result).toBeNull()
    expect(save).not.toHaveBeenCalled()

    landSermon()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBe("saved")
    expect(one().activeId).toBe("main")
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("does not count a save as the last word when a set sent during it lands later", async () => {
    expect(await flushDesks()).toBe("saved")
    save.mockClear()
    desks.rename("main", "Front")
    let finish = () => {}
    save.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    let result: string | null = null
    void flushDesks().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(1)

    // While that save is on disk: Worship, with a slow set, then back to Main.
    const land = holdNextSet()
    desks.switchTo("worship")
    desks.switchTo("main")
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBeNull()

    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBe("saved")
    expect(one().activeId).toBe("main")
    expect(savedNames()).toEqual(["Front", "Worship", "Sermon"])
    expect(save).toHaveBeenCalledTimes(2)
  })

  it("waits for a set still on its way before it saves", async () => {
    let land = () => {}
    set.mockImplementationOnce(
      (k: string, v: unknown) => new Promise<void>((r) => (land = () => r(void saved.set(k, v)))),
    )
    desks.rename("main", "Front")
    desks.rename("worship", "Songs")
    await vi.advanceTimersByTimeAsync(500)
    // The save waits, since the first set could still land over the second.
    expect(save).not.toHaveBeenCalled()

    land()
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(1)
    expect(savedNames()).toEqual(["Front", "Songs", "Sermon"])
  })

  it("hands the store the desks again on a reload after a set failed", async () => {
    set.mockImplementationOnce(() => Promise.reject(new Error("store busy")))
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

  // Last, since the save it starts never settles.
  it("does not hold the window open when the disk never answers", async () => {
    save.mockImplementationOnce(() => new Promise(() => {}))
    desks.rename("main", "Front")
    let closed = false
    void close.handler!().then(() => (closed = true))
    await vi.advanceTimersByTimeAsync(1999)
    expect(closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(closed).toBe(true)
  })
})
