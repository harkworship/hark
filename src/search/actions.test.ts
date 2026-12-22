import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }))

import { island } from "@/engine/island"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import { addSong, sendSong } from "./actions"
import { GRACE } from "./fixtures"

const HIT = {
  id: GRACE.id,
  number: GRACE.number,
  title: GRACE.title,
  hymnalSlug: "sda",
} as SongSummary
const TWI: Song = { ...GRACE, id: 900, title: "Adom nwonwaso", hymnalSlug: "twi" }
const FAMILY = [
  { slug: "sda", name: "SDA Hymnal", family: "adventist" },
  { slug: "twi", name: "Twi Hymnal", family: "adventist" },
] as HymnalInfo[]

/** What the library answers with. A string is the reason it couldn't be read. */
let sibling: Song | null | string

beforeEach(() => {
  island.reset()
  sibling = TWI
  useScheduleStore.setState({ items: [] })
  useSongStore.setState({ hymnals: FAMILY, selectedSong: null, familySibling: null })
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "get_song") return Promise.resolve(GRACE)
    if (cmd === "get_family_sibling")
      return typeof sibling === "string" ? Promise.reject(sibling) : Promise.resolve(sibling)
    return Promise.resolve(null)
  })
})

afterEach(() => island.reset())

const ONE_LANGUAGE = {
  tone: "warn",
  title: "Couldn't open Hymn 108 in its other language",
}

describe("a hymn that has another language", () => {
  it("goes to Preview paired, and says nothing", async () => {
    expect(await sendSong(HIT)).toBe(true)
    expect(useSongStore.getState().familySibling).toEqual(TWI)
    expect(island.get().notice).toBeNull()
  })

  it("still goes to Preview when the other language can't be read, and says so", async () => {
    sibling = "database is locked"
    expect(await sendSong(HIT)).toBe(true)
    expect(useSongStore.getState().selectedSong).toEqual(GRACE)
    expect(island.get().notice).toMatchObject(ONE_LANGUAGE)
  })

  it("says so when it was added, rather than only that it was added", async () => {
    sibling = "database is locked"
    await addSong(HIT)
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice).toMatchObject(ONE_LANGUAGE)
  })

  it("says nothing when the operator has moved on", async () => {
    sibling = "database is locked"
    expect(await sendSong(HIT, undefined, () => false)).toBe(false)
    expect(island.get().notice).toBeNull()
  })

  it("has none in the library, which is not a fault", async () => {
    sibling = null
    await addSong(HIT)
    expect(island.get().notice).toMatchObject({ tone: "success", title: "Added to the schedule" })
  })
})
