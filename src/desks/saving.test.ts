// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { saved, save, close } = vi.hoisted(() => ({
  saved: new Map<string, unknown>(),
  save: vi.fn(() => Promise.resolve()),
  close: { handler: null as null | (() => Promise<void>) },
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(saved.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void saved.set(k, v)),
      save,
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

import { desks, hydrateDesks, startDeskSaving } from "./store"

const savedNames = () => (saved.get("desks") as { name: string }[]).map((d) => d.name)

describe("saving desks as the window goes", () => {
  let stop: () => void

  beforeAll(() => hydrateDesks())

  beforeEach(() => {
    vi.useFakeTimers()
    desks.reset()
    saved.clear()
    save.mockClear()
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

  it("starts the save on a reload", async () => {
    desks.switchTo("sermon")
    window.dispatchEvent(new Event("beforeunload"))
    await vi.advanceTimersByTimeAsync(0)
    expect(save).toHaveBeenCalledTimes(1)
    expect(saved.get("activeId")).toBe("sermon")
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
