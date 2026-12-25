import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

const { mockInvoke, mockError, mockWarn, mockClear } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockError: vi.fn(),
  mockWarn: vi.fn(),
  mockClear: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }))
vi.mock("@/engine/notify", () => ({
  notify: { error: mockError, warn: mockWarn, clear: mockClear },
}))

import { startSongs } from "@/engine/songs"
import { openSong, songActions } from "./songs"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { HymnalInfo, Song, SongSummary } from "@/types"

beforeEach(() => {
  mockInvoke.mockReset()
  mockError.mockReset()
  mockWarn.mockReset()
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

describe("two hymnal lists on their way at once", () => {
  const hymnal = (slug: string) => ({ slug, name: slug, family: null }) as HymnalInfo
  const slugs = () => useSongStore.getState().hymnals.map((h) => h.slug)

  it.each(["give", "fail"] as const)(
    "keeps the newer list when the older one lands after it (%s)",
    async (settle) => {
      const slow = later<HymnalInfo[]>()
      mockInvoke.mockReturnValueOnce(slow.answer).mockResolvedValueOnce([hymnal("new")])
      const older = songActions.loadHymnals()
      await songActions.loadHymnals("new")
      slow[settle]([hymnal("old")])
      await older
      expect(slugs()).toEqual(["new"])
      expect(useSongStore.getState().selectedHymnal).toBe("new")
      expect(mockError).not.toHaveBeenCalled()
    },
  )

  it("still shows an older list while the newer one is on its way", async () => {
    const slow = later<HymnalInfo[]>()
    mockInvoke.mockResolvedValueOnce([hymnal("old")]).mockReturnValueOnce(slow.answer)
    const older = songActions.loadHymnals()
    const newer = songActions.loadHymnals()
    await older
    expect(slugs()).toEqual(["old"])
    slow.fail("db locked")
    await newer
    expect(slugs()).toEqual(["old"])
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

/** An answer from the backend the test gives when it wants to. */
function later<T>() {
  let give!: (value: T) => void
  let fail!: (reason: unknown) => void
  const answer = new Promise<T>((resolve, reject) => {
    give = resolve
    fail = reject
  })
  return { answer, give, fail }
}

describe("searching for a song", () => {
  const hit = (id: number) => ({ id, title: `Hymn ${id}` }) as SongSummary
  const found = () => useSongStore.getState().results.map((s) => s.id)

  beforeEach(() =>
    useSongStore.setState({ query: "", answered: "", results: [], listed: false, failed: false }),
  )

  it("tells a search that failed from one that found nothing", async () => {
    mockInvoke.mockRejectedValueOnce("db locked")
    await songActions.search("grace")
    expect(useSongStore.getState()).toMatchObject({ results: [], listed: true, failed: true })

    mockInvoke.mockResolvedValueOnce([])
    await songActions.refresh()
    expect(useSongStore.getState()).toMatchObject({ results: [], listed: true, failed: false })
  })

  it("keeps the words typed beside the songs found, and says which words those are for", async () => {
    vi.useFakeTimers()
    try {
      const slow = later<SongSummary[]>()
      mockInvoke.mockReturnValue(slow.answer)
      songActions.searchTyped("grace")
      expect(useSongStore.getState()).toMatchObject({ query: "grace", answered: "" })
      await vi.advanceTimersByTimeAsync(200)
      expect(useSongStore.getState().answered).toBe("")
      slow.give([hit(1)])
      await vi.advanceTimersByTimeAsync(0)
      expect(useSongStore.getState()).toMatchObject({ query: "grace", answered: "grace" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("puts the song of that name first, then those that start with the words", async () => {
    const named = (id: number, title: string, number: number | null = id) =>
      ({ id, number, title }) as SongSummary
    mockInvoke.mockResolvedValue([
      named(1, "The Lord Has Blessed Us"),
      named(2, "Blessed Assurance"),
      named(3, "Oh, How Blessed"),
      named(4, "Blessed"),
    ])
    await songActions.search(" blessed ")
    expect(found()).toEqual([4, 2, 1, 3])

    mockInvoke.mockResolvedValue([named(5, "Ten Thousand", 110), named(6, "Any", 10)])
    await songActions.search("10")
    expect(found()).toEqual([6, 5])
  })

  it("keeps a hymnal in its own order while it is only looked through", async () => {
    mockInvoke.mockResolvedValue([hit(3), hit(1), hit(2)])
    await songActions.search("")
    expect(found()).toEqual([3, 1, 2])
  })

  it("empties the field when it browses again", async () => {
    mockInvoke.mockResolvedValue([])
    await songActions.search("grace")
    await songActions.search("")
    expect(useSongStore.getState()).toMatchObject({ query: "", answered: "" })
  })

  it("drops the songs of the search before when a search fails", async () => {
    mockInvoke.mockResolvedValueOnce([hit(1)])
    await songActions.search("grace")
    mockInvoke.mockRejectedValueOnce("db locked")
    await songActions.search("mercy")
    expect(found()).toEqual([])
  })

  it("keeps the newest search when an older one answers or fails after it", async () => {
    for (const settle of ["give", "fail"] as const) {
      const slow = later<SongSummary[]>()
      mockInvoke.mockReturnValueOnce(slow.answer).mockResolvedValueOnce([hit(2)])
      const older = songActions.search("gra")
      await songActions.search("grace")
      slow[settle]([hit(1)])
      await older
      expect(found()).toEqual([2])
      expect(useSongStore.getState().failed).toBe(false)
    }
  })
})

describe("the songs at startup", () => {
  const h = (slug: string) => ({ slug, name: slug, family: null }) as HymnalInfo
  const asked = (cmd: string) =>
    mockInvoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args as unknown)

  /** Hark starts. The hymnals land when the test gives them, and the rest answers at once. */
  function startUp(selectedHymnal: string | null) {
    useSongStore.setState({ query: "", answered: "", results: [], listed: false, selectedHymnal })
    const hymnals = later<HymnalInfo[]>()
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "list_hymnals"
        ? hymnals.answer
        : Promise.resolve([{ id: 7, title: "Give Me the Bible" } as SongSummary]),
    )
    onTestFinished(startSongs())
    return hymnals
  }

  it("lists every song of the hymnal once the hymnals are in", async () => {
    const hymnals = startUp("sda")
    expect(useSongStore.getState().listed).toBe(false)
    hymnals.give([h("sda")])
    await vi.waitFor(() => expect(useSongStore.getState().listed).toBe(true))
    expect(useSongStore.getState().results.map((s) => s.title)).toEqual(["Give Me the Bible"])
    expect(asked("list_songs")).toMatchObject([{ hymnal: "sda" }])
  })

  it("searches words typed meanwhile again, in the hymnal the list settled on", async () => {
    const hymnals = startUp("gone")
    await songActions.search("grace")
    hymnals.give([h("sda")])
    await vi.waitFor(() => expect(asked("search_songs")).toHaveLength(2))
    expect(asked("search_songs")).toMatchObject([
      { query: "grace", hymnal: "gone" },
      { query: "grace", hymnal: "sda" },
    ])
    expect(asked("list_songs")).toEqual([])
    expect(useSongStore.getState().query).toBe("grace")
  })
})

describe("opening a song", () => {
  const song = (id: number): Song => ({
    id,
    number: id,
    title: `Hymn ${id}`,
    collection: "SDA Hymnal",
    hymnalSlug: "sda",
    sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "line" }],
  })
  const opened = () => useSongStore.getState().selectedSong?.id ?? null

  beforeEach(() => useSongStore.setState({ selectedSong: null }))

  it("says when a song can't be read, or is gone", async () => {
    mockInvoke.mockRejectedValueOnce("db locked")
    expect(await openSong("sda", 1)).toBeNull()
    expect(mockError).toHaveBeenLastCalledWith(
      "Couldn't open that song",
      expect.objectContaining({ detail: "db locked" }),
    )

    mockInvoke.mockResolvedValueOnce(null)
    expect(await openSong("sda", 1)).toBeNull()
    expect(mockError).toHaveBeenCalledTimes(2)
  })

  it("keeps the last song asked for when an earlier one arrives or fails after it", async () => {
    for (const settle of ["give", "fail"] as const) {
      const slow = later<Song | null>()
      mockInvoke.mockReturnValueOnce(slow.answer).mockResolvedValueOnce(song(2))
      const earlier = openSong("sda", 1)
      await openSong("sda", 2)
      slow[settle](song(1))
      await earlier
      expect(opened()).toBe(2)
    }
    expect(mockError).not.toHaveBeenCalled()
  })

  it.each([
    ["another hymn", song(2)],
    ["the same number in another hymnal", { ...song(1), hymnalSlug: "nch" }],
  ])("drops a late other language once %s is open", async (_, next) => {
    useSongStore.setState({
      hymnals: [{ slug: "sda", name: "SDA Hymnal", family: "sda" } as HymnalInfo],
    })
    for (const settle of ["give", "fail"] as const) {
      const slow = later<Song | null>()
      mockInvoke
        .mockResolvedValueOnce(song(1))
        .mockReturnValueOnce(slow.answer)
        .mockResolvedValueOnce(next)
        .mockResolvedValue(null)
      await openSong("sda", 1)
      await openSong(next.hymnalSlug, next.id)
      slow[settle]({ ...song(1), hymnalSlug: "twi" })
      await new Promise((r) => setTimeout(r, 0))
      expect(useSongStore.getState()).toMatchObject({ selectedSong: next, familySibling: null })
    }
    expect(mockWarn).not.toHaveBeenCalled()
  })

  it("says when the hymn's other language can't be read", async () => {
    useSongStore.setState({
      hymnals: [{ slug: "sda", name: "SDA Hymnal", family: "sda" } as HymnalInfo],
    })
    mockInvoke.mockResolvedValueOnce(song(1)).mockRejectedValueOnce("db locked")
    await openSong("sda", 1)
    await vi.waitFor(() =>
      expect(mockWarn).toHaveBeenCalledWith(
        "Couldn't open Hymn 1 in another language",
        expect.objectContaining({ detail: expect.stringContaining("one language") }),
      ),
    )
  })
})
