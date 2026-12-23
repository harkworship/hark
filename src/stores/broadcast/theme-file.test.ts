import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"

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
  /** Two themes the operator made. */
  const customThemes = ["old", "songs"].map((id) => ({
    ...BUILTIN_THEMES[1]!,
    id,
    name: id,
    builtin: false,
  }))

  it("uses the one theme an old file names for both scripture and songs", async () => {
    const store = await open({ customThemes, activeThemeId: "old" })
    expect(store()).toMatchObject({ scriptureThemeId: "old", songThemeId: "old" })
  })

  it("lets a theme chosen for one kind win over the old one", async () => {
    const store = await open({ customThemes, activeThemeId: "old", songThemeId: "songs" })
    expect(store()).toMatchObject({ scriptureThemeId: "old", songThemeId: "songs" })
  })

  it("uses the default for a chosen theme that isn't there any more", async () => {
    const first = BUILTIN_THEMES[0]!.id
    const chosen = BUILTIN_THEMES[2]!.id
    const store = await open({ customThemes, scriptureThemeId: "gone", songThemeId: chosen })
    expect(store()).toMatchObject({ scriptureThemeId: first, songThemeId: chosen })
  })

  it("uses the default when there are no themes of the operator's own either", async () => {
    const store = await open({ scriptureThemeId: 4, activeThemeId: "gone" })
    const first = BUILTIN_THEMES[0]!.id
    expect(store()).toMatchObject({ scriptureThemeId: first, songThemeId: first })
  })

  it.each([
    [undefined, true],
    ["new", true],
    [2, false],
  ])(
    "keeps the hymn area an old theme was made with (format %j: %j)",
    async (themeFormat, kept) => {
      const plain = { ...customThemes[0]!, song: undefined }
      const store = await open({ customThemes: [plain], themeFormat })
      expect(store().themes.find((t) => t.id === "old")?.song?.ownArea ?? false).toBe(kept)
    },
  )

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
