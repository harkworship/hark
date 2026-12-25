import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song, SongSummary } from "@/types"

const disk = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (key: string) => Promise.resolve(disk.get(key)),
      set: (key: string, value: unknown) => Promise.resolve(void disk.set(key, value)),
      save: () => Promise.resolve(),
    }),
}))

/** Start Hark afresh and load what the last run saved. */
async function start() {
  vi.resetModules()
  const { hydrateSongPrefs, useSongStore } = await import("./song-store")
  await hydrateSongPrefs()
  return useSongStore
}

beforeEach(() => disk.clear())

describe("which language of a hymn shows", () => {
  it.each(["primary", "secondary", "both"] as const)(
    "comes back as %s after a restart",
    async (mode) => {
      const store = await start()
      // Set it away from the mode first, so picking the usual one is a change too.
      store.getState().setDisplayMode(mode === "both" ? "secondary" : "both")
      store.getState().setDisplayMode(mode)
      await vi.waitFor(() => expect(disk.get("displayMode")).toBe(mode))
      expect((await start()).getState().displayMode).toBe(mode)
    },
  )

  it("is the hymn's own language on a new install, or when the file holds something else", async () => {
    expect((await start()).getState().displayMode).toBe("primary")
    disk.set("displayMode", "twi")
    expect((await start()).getState().displayMode).toBe("primary")
  })

  it("is all that's saved: the song that was open is not", async () => {
    const store = await start()
    store.getState().setSelectedSong({ id: 1 } as Song)
    store.getState().setDisplayMode("both")
    await vi.waitFor(() => expect(disk.get("displayMode")).toBe("both"))
    expect([...disk.keys()]).toEqual(["displayMode"])
  })
})

describe("the open song", () => {
  it("starts with no slide marked and no other language when another one opens", async () => {
    const store = await start()
    store.getState().setSelectedSong({ id: 1 } as Song)
    store.getState().setActiveSectionIndex(3)
    store.getState().setFamilySibling({ id: 2 } as Song)
    store.getState().setSelectedSong({ id: 5 } as Song)
    expect(store.getState()).toMatchObject({
      selectedSong: { id: 5 },
      activeSectionIndex: null,
      familySibling: null,
    })
  })
})

describe("a song search", () => {
  const found = [{ id: 1 }] as SongSummary[]

  it("tells a search that broke from one that found nothing", async () => {
    const store = await start()
    expect(store.getState()).toMatchObject({ listed: false, failed: false })
    store.getState().setResults(found, "grace")
    store.getState().setSearchFailed()
    expect(store.getState()).toMatchObject({ results: [], listed: true, failed: true })
    // The next one that works clears it.
    store.getState().setResults([], "zzz")
    expect(store.getState()).toMatchObject({ results: [], answered: "zzz", failed: false })
  })
})
