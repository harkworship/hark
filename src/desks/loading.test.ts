// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Each test loads a fresh store module, since hydration runs once per module.
const { file, set, save } = vi.hoisted(() => ({
  file: { get: (): Promise<unknown> => Promise.resolve(undefined) },
  set: vi.fn(() => Promise.resolve()),
  save: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () => Promise.resolve({ get: () => file.get(), set, save }),
}))
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: () => Promise.resolve(() => {}) }),
}))

async function freshStore() {
  vi.resetModules()
  return import("./store")
}

describe("closing after a load that found nothing usable", () => {
  beforeEach(() => {
    set.mockClear()
    save.mockClear()
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("does not write the first-run desks over a file it could not read", async () => {
    file.get = () => Promise.reject(new Error("bad json"))
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    await hydrateDesks()
    expect(desks.get().activeId).toBe("main")

    await flushDesks()
    expect(set).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it("writes nothing for an empty file until the operator changes something", async () => {
    file.get = () => Promise.resolve(undefined)
    const { desks, flushDesks, hydrateDesks } = await freshStore()
    await hydrateDesks()

    await flushDesks()
    expect(set).not.toHaveBeenCalled()

    desks.rename("main", "Front")
    await flushDesks()
    expect(set).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
  })
})
