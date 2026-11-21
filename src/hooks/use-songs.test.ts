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

beforeEach(() => {
  mockInvoke.mockReset()
  mockError.mockReset()
  mockClear.mockReset()
  useSongStore.setState({ hymnals: [], selectedHymnal: null })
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
