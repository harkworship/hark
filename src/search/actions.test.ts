import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }))

import { island } from "@/engine/island"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"
import { addSong, sendSong, songIn } from "./actions"
import { GRACE } from "./fixtures"
import { openSong } from "./songs"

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
/** Whether the list of hymnals can be read. */
let listRead: boolean

beforeEach(() => {
  island.reset()
  sibling = TWI
  listRead = true
  useScheduleStore.setState({ items: [] })
  useSongStore.setState({
    hymnals: FAMILY,
    selectedSong: null,
    familySibling: null,
    displayMode: "both",
  })
  mockInvoke.mockReset()
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "get_song") return Promise.resolve(GRACE)
    if (cmd === "list_hymnals")
      return listRead ? Promise.resolve(FAMILY) : Promise.reject("database is locked")
    if (cmd === "get_family_sibling")
      return typeof sibling === "string" ? Promise.reject(sibling) : Promise.resolve(sibling)
    return Promise.resolve(null)
  })
})

afterEach(() => island.reset())

const ONE_LANGUAGE = {
  tone: "warn",
  title: "Couldn't open Hymn 108 in another language",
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

  it("says so when the hymnals can't be read, so there may be another language", async () => {
    useSongStore.setState({ hymnals: [] })
    listRead = false
    expect(await sendSong(HIT)).toBe(true)
    expect(island.get().notice).toMatchObject(ONE_LANGUAGE)

    island.reset()
    listRead = true
    expect(await sendSong(HIT)).toBe(true)
    expect(useSongStore.getState().familySibling).toEqual(TWI)
    expect(island.get().notice).toBeNull()
  })

  it("says nothing when hymns are set to show in one language anyway", async () => {
    useSongStore.setState({ displayMode: "primary" })
    sibling = "database is locked"
    expect(await sendSong(HIT)).toBe(true)
    expect(island.get().notice).toBeNull()
    await addSong(HIT)
    expect(island.get().notice).toMatchObject({ tone: "success", title: "Added to the schedule" })
  })

  it("does nothing and says nothing when the operator has moved on", async () => {
    sibling = "database is locked"
    expect(await sendSong(HIT, undefined, () => false)).toBe(false)
    await addSong(HIT, false, () => false)
    expect(useScheduleStore.getState().items).toEqual([])
    expect(useSongStore.getState().selectedSong).toBeNull()
    expect(island.get().notice).toBeNull()
  })

  it("keeps the song sent in the Songs tab when one opened there before it comes late", async () => {
    let arrive!: (song: Song) => void
    mockInvoke.mockReturnValueOnce(new Promise<Song>((r) => (arrive = r)))
    const late = openSong("twi", TWI.id)
    expect(await sendSong(HIT)).toBe(true)
    arrive(TWI)
    await late
    expect(useSongStore.getState().selectedSong).toEqual(GRACE)
  })

  it("has none in the library, which is not a fault", async () => {
    sibling = null
    await addSong(HIT)
    expect(island.get().notice).toMatchObject({ tone: "success", title: "Added to the schedule" })
  })
})

it("doesn't call a song scheduled when another hymnal's song with the same id is", async () => {
  await addSong(HIT, false)
  const { items } = useScheduleStore.getState()
  expect(songIn(items, HIT)).toBe(true)
  expect(songIn(items, { ...HIT, title: "Adom nwonwaso", hymnalSlug: "twi" })).toBe(false)
})
