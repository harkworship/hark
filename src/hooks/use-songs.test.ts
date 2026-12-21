import { beforeEach, describe, expect, it, vi } from "vitest"

const { mockInvoke, mockError, mockClear } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockError: vi.fn(),
  mockClear: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }))
vi.mock("@/engine/notify", () => ({ notify: { error: mockError, clear: mockClear } }))

import { songActions } from "./use-songs"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { HymnalInfo } from "@/types"

beforeEach(() => {
  mockInvoke.mockReset()
  mockError.mockReset()
  mockClear.mockReset()
  useSongStore.setState({ hymnals: [], selectedHymnal: null })
  useSettingsStore.setState({ hymnalsOff: [] })
})

describe("loading the hymnals", () => {
  it("says they did not load and offers to try again", async () => {
    mockInvoke.mockRejectedValue("db locked")
    await songActions.loadHymnals()

    expect(useSongStore.getState().hymnals).toEqual([])
    expect(mockError).toHaveBeenCalledWith(
      "The hymnals did not load",
      expect.objectContaining({
        detail: "db locked",
        action: expect.objectContaining({ label: "Try again" }),
      }),
    )
  })

  it("loads them when the notice's button is pressed, and takes the notice down", async () => {
    mockInvoke.mockRejectedValue("db locked")
    await songActions.loadHymnals()
    const retry = mockError.mock.calls[0][1].action.run as () => void

    mockInvoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "list_hymnals" ? [{ slug: "sda", name: "SDA Hymnal", family: null, count: 1 }] : [],
      ),
    )
    retry()
    await vi.waitFor(() => expect(useSongStore.getState().hymnals).toHaveLength(1))
    expect(mockClear).toHaveBeenCalledWith("hymnals-failed")
  })

  it("says nothing when they load", async () => {
    mockInvoke.mockResolvedValue([])
    await songActions.loadHymnals()
    expect(mockError).not.toHaveBeenCalled()
  })
})

describe("hymnals turned off", () => {
  const h = (slug: string, family: string | null = null): HymnalInfo => ({
    slug,
    name: slug,
    language: "en",
    family,
    builtin: true,
    sortOrder: 0,
    songCount: 1,
  })
  const HYMNALS = [h("sda", "sda"), h("popular"), h("sda-twi", "sda"), h("nkekaho")]

  async function load(selected: string | null, off: string[]) {
    mockInvoke.mockResolvedValue(HYMNALS)
    useSongStore.setState({ selectedHymnal: selected })
    useSettingsStore.setState({ hymnalsOff: off })
    await songActions.loadHymnals()
    return useSongStore.getState().selectedHymnal
  }

  it("moves the selection off a hymnal that is turned off", async () => {
    expect(await load("popular", ["popular"])).toBe("sda")
    expect(await load("popular", ["popular", "sda", "sda-twi"])).toBe("nkekaho")
  })

  it("with the English SDA off, its Twi version takes the selection", async () => {
    expect(await load("sda", ["sda"])).toBe("sda-twi")
  })

  it("falls back to All when every hymnal is off", async () => {
    expect(await load("popular", ["sda", "popular", "sda-twi", "nkekaho"])).toBeNull()
  })

  it("keeps a selection that is still on, and keeps All", async () => {
    expect(await load("nkekaho", ["popular"])).toBe("nkekaho")
    expect(await load(null, ["popular"])).toBeNull()
  })
})
