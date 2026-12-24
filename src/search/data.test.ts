import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { chapterOf, forgetSongs, RETRY_MS, retrySong, songOf } from "./data"
import { answer, GRACE } from "./fixtures"
import type { Song } from "@/types"

beforeEach(() => {
  invoke.mockReset()
  forgetSongs()
})
afterEach(() => vi.restoreAllMocks())

describe("search lookups", () => {
  it("asks again for a chapter that failed to load, without blanking it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    invoke.mockRejectedValueOnce(new Error("busy")).mockImplementation(answer)
    expect(await chapterOf(1, 43, 3)).toEqual([])
    expect(await chapterOf(1, 43, 3)).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(1)
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now + RETRY_MS)
    // This look asks again and still gets the empty answer meanwhile.
    expect(await chapterOf(1, 43, 3)).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(2)
    await vi.waitFor(async () => expect(await chapterOf(1, 43, 3)).toHaveLength(36))
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it("reads songs again once the hymnals change", async () => {
    invoke.mockImplementation(answer)
    expect((await songOf("sda", GRACE.id))?.sections).toHaveLength(4)
    const one = { ...GRACE, sections: GRACE.sections.slice(0, 1) }
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "get_song" ? one : answer(cmd, args),
    )
    expect((await songOf("sda", GRACE.id))?.sections).toHaveLength(4)
    forgetSongs()
    expect((await songOf("sda", GRACE.id))?.sections).toHaveLength(1)
  })

  it("drops a second try at a song that lands after the hymnals change", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    invoke.mockRejectedValueOnce(new Error("busy"))
    expect(await songOf("sda", GRACE.id)).toBeNull()
    let land!: (song: Song) => void
    invoke.mockReturnValueOnce(new Promise<Song>((r) => (land = r)))
    const again = retrySong("sda", GRACE.id)
    forgetSongs()
    const edited = { ...GRACE, title: "Edited" }
    invoke.mockResolvedValueOnce(edited)
    expect(await songOf("sda", GRACE.id)).toBe(edited)
    land(GRACE)
    await again
    expect(await songOf("sda", GRACE.id)).toBe(edited)
  })
})
