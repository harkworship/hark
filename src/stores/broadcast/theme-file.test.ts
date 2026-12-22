import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { disk } = vi.hoisted(() => ({ disk: { get: vi.fn(), set: vi.fn(), save: vi.fn() } }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn(async () => disk) }))

/** The themes as Hark opens them from a file holding `saved`. */
async function open(saved: Record<string, unknown>) {
  disk.get.mockImplementation(async (key: string) => saved[key])
  const { hydrateBroadcastThemes, useBroadcastStore } = await import("@/stores/broadcast-store")
  await hydrateBroadcastThemes()
  return useBroadcastStore.getState
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe("the themes file", () => {
  it("uses the one theme an old file names for both scripture and songs", async () => {
    const store = await open({ activeThemeId: "old" })
    expect(store()).toMatchObject({ scriptureThemeId: "old", songThemeId: "old" })
  })

  it("lets a theme chosen for one kind win over the old one", async () => {
    const store = await open({ activeThemeId: "old", songThemeId: "songs" })
    expect(store()).toMatchObject({ scriptureThemeId: "old", songThemeId: "songs" })
  })

  it("is written once after a run of changes, whichever part of it changed", async () => {
    const store = await open({})
    const written = async () => {
      await vi.advanceTimersByTimeAsync(1000)
      const saves = disk.save.mock.calls.length
      disk.save.mockClear()
      return saves
    }
    store().saveTheme({ ...store().themes[0], id: "mine", name: "Mine", builtin: false })
    store().saveTheme({ ...store().themes[0], id: "mine", name: "Mine again", builtin: false })
    expect(await written()).toBe(1)
    expect(disk.set).toHaveBeenCalledWith("customThemes", [
      expect.objectContaining({ name: "Mine again" }),
    ])
    store().setDefaultTheme("scripture", "mine")
    expect(await written()).toBe(1)
    store().setDefaultTheme("song", "mine")
    expect(await written()).toBe(1)
    store().setProgram({ reference: "John 3:16", segments: [] })
    expect(await written()).toBe(0)
  })
})
