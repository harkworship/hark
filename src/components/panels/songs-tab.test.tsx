// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const found = vi.hoisted(() => ({
  rows: [] as unknown[],
  song: Promise.resolve<unknown>(null),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    if (cmd === "list_hymnals")
      return Promise.resolve([
        {
          slug: "sda",
          name: "SDA Hymnal",
          language: "en",
          family: null,
          builtin: true,
          songCount: 2,
        },
      ])
    if (cmd === "search_songs") return Promise.resolve(found.rows)
    if (cmd === "list_songs") return Promise.resolve([])
    if (cmd === "get_song") return found.song
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { type } from "@/components/panels/builder/test-helpers"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { startSongs } from "@/engine/songs"
import { openSong, songActions } from "@/search/songs"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { scheduleActions, startSongFollow, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { doubleClick } from "@/test/keys"
import type { Song } from "@/types"
import { SongsTab } from "./songs-tab"

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))

/** A mouse press as the webview sends it, from pointerdown to click. */
const press = async (el: Element) => {
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
  })
}
const key = (k: string, target: Element = document.activeElement ?? document.body) => {
  const e = new KeyboardEvent("keydown", {
    key: k,
    code: k === " " ? "Space" : k,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(e)
  return e
}

describe("the hymnal select", () => {
  let root: Root
  let stop: () => void
  let stopSongs: () => void
  const trigger = () => document.querySelector<HTMLElement>("[role=combobox]")!
  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) =>
      o.textContent?.includes(name),
    )!

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = () => {}
    useSongStore.setState({ selectedHymnal: null, selectedSong: null })
    document.body.innerHTML = ""
    stop = startKeymap()
    // The engine loads the hymnals now, not the tab.
    stopSongs = startSongs()
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SongsTab />))
    await settle()
  })

  afterEach(() => {
    act(() => root.unmount())
    stop()
    stopSongs()
  })

  it("leaves Space to Take after a hymnal picked with the mouse", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      await press(trigger())
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      await press(option("SDA Hymnal"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await settle()
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(document.activeElement).not.toBe(trigger())
      await act(async () => void key(" "))
      expect(document.querySelector("[role=listbox]")).toBeNull()
      expect(take).toHaveBeenCalledTimes(1)
    } finally {
      take.mockRestore()
    }
  })

  it("gives focus back to the select after a hymnal picked from the keyboard", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      act(() => trigger().focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      act(() => option("SDA Hymnal").focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger()))
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(take).not.toHaveBeenCalled()
    } finally {
      take.mockRestore()
    }
  })

  it("leaves Space to Take after a mouse pick in a list opened from the keyboard", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
      act(() => trigger().focus())
      await act(async () => void key("Enter"))
      await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
      await press(option("SDA Hymnal"))
      await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
      await settle()
      expect(useSongStore.getState().selectedHymnal).toBe("sda")
      expect(document.activeElement).not.toBe(trigger())
    } finally {
      take.mockRestore()
    }
  })

  it("gives focus back to the select after a pick from the keys in a list opened with the mouse", async () => {
    await press(trigger())
    await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
    act(() => option("SDA Hymnal").focus())
    await act(async () => void key("Enter"))
    await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()))
    expect(useSongStore.getState().selectedHymnal).toBe("sda")
  })

  it("leaves Space to Take after a list opened with the mouse closes on a click outside it", async () => {
    await press(trigger())
    await vi.waitFor(() => expect(option("SDA Hymnal")).toBeDefined())
    await press(document.body)
    await vi.waitFor(() => expect(document.querySelector("[role=listbox]")).toBeNull())
    await settle()
    expect(document.activeElement).not.toBe(trigger())
    expect(useSongStore.getState().selectedHymnal).toBeNull()
  })
})

const SONG: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a" },
    { position: 1, label: "Refrain", kind: "refrain", text: "ref a" },
  ],
}

const TWI: Song = {
  id: 99,
  number: 7,
  title: "Twi Hymn",
  collection: "Twi Hymnal",
  hymnalSlug: "twi",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "twi a" },
    { position: 1, label: "Refrain", kind: "refrain", text: "twi ref" },
  ],
}

describe("a hymn search that fails", () => {
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    useSongStore.setState({ selectedSong: null, results: [], listed: true, failed: true })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SongsTab />))
  })

  afterEach(() => act(() => root.unmount()))

  it("says it couldn't search, not that there are no songs, and tries again when asked", async () => {
    const text = () => document.body.textContent
    expect(text()).toContain("Hark couldn't search the songs")
    expect(text()).not.toContain("No songs yet")

    const again = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again",
    )!
    await press(again)
    await settle()
    expect(useSongStore.getState().failed).toBe(false)
    expect(text()).not.toContain("Hark couldn't search the songs")
  })
})

describe("songs tab", () => {
  let root: Root

  beforeEach(() => {
    // The room sees it only while a screen is on.
    useOutputStore.setState({ outputOpen: true })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, liveSlideIndex: 0 })
    useSongStore.setState({
      hymnals: [],
      selectedSong: SONG,
      activeSectionIndex: null,
      familySibling: TWI,
      displayMode: "primary",
    })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("takes the Live label off a stanza switched to another language until Take", async () => {
    // The engine loads the hymnals now, not the tab.
    await act(() => songActions.loadHymnals())
    await act(async () => root.render(<SongsTab />))
    const stanza = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Verse 1"))!
    const toggle = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === label)!

    // Double-click takes the English stanza.
    await act(async () => doubleClick(stanza()))
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("line a")
    expect(stanza().className).toContain("border-live")
    expect(stanza().textContent).toContain("Live")

    // Switch to Twi without taking. The panel shows Twi, Program still English.
    await act(async () => toggle("Secondary").click())
    expect(stanza().textContent).toContain("twi a")
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("line a")
    expect(stanza().className).not.toContain("border-live")
    expect(stanza().textContent).not.toContain("Live")
    expect(stanza().textContent).toContain("In preview")

    // Taking the Twi stanza turns it red.
    await act(async () => doubleClick(stanza()))
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("twi a")
    expect(stanza().className).toContain("border-live")

    // Back to English without taking: Program shows Twi, so English is not red.
    await act(async () => toggle("EN").click())
    expect(stanza().textContent).toContain("line a")
    expect(stanza().className).not.toContain("border-live")
  })

  it("leaves the open song and shows what it found when the operator types", async () => {
    vi.useFakeTimers()
    found.rows = [
      { id: 8, number: 8, title: "Found Hymn", collection: "SDA Hymnal", hymnalSlug: "sda" },
    ]
    try {
      await act(async () => root.render(<SongsTab />))
      const field = document.querySelector("input")!
      field.focus()
      type(field, "found")
      expect(useSongStore.getState().selectedSong).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(200))
      expect(document.body.textContent).toContain("Found Hymn")
      expect(document.activeElement).toBe(field)
    } finally {
      found.rows = []
      vi.useRealTimers()
    }
  })

  it("shows the words of the last search when the tab opens again, beside what they found", async () => {
    vi.useFakeTimers()
    try {
      useSongStore.setState({ selectedSong: null })
      await act(async () => root.render(<SongsTab />))
      type(document.querySelector("input")!, "zzz")
      await act(() => vi.advanceTimersByTimeAsync(200))
      expect(document.body.textContent).toContain("Nothing found for “zzz”")

      act(() => root.render(null))
      await act(async () => root.render(<SongsTab />))
      expect(document.querySelector("input")!.value).toBe("zzz")
      expect(document.body.textContent).toContain("Nothing found for “zzz”")
      expect(document.body.textContent).not.toContain("No songs yet")
    } finally {
      vi.useRealTimers()
    }
  })

  it("says nothing was found only for words it has searched", async () => {
    vi.useFakeTimers()
    try {
      useSongStore.setState({ selectedSong: null })
      await act(async () => root.render(<SongsTab />))
      const field = document.querySelector("input")!
      type(field, "zzz")
      await act(() => vi.advanceTimersByTimeAsync(200))
      type(field, "amazing")
      expect(document.body.textContent).toContain("Nothing found for “zzz”")
      expect(document.body.textContent).not.toContain("“amazing”")
      await act(() => vi.advanceTimersByTimeAsync(200))
      expect(document.body.textContent).toContain("Nothing found for “amazing”")
    } finally {
      vi.useRealTimers()
    }
  })

  it("says which hymnal it looked in, and looks in all of them when asked", async () => {
    const info = { language: "en", family: null, builtin: true, songCount: 2, sortOrder: 0 }
    useSongStore.setState({
      selectedSong: null,
      selectedHymnal: "folder",
      hymnals: [
        { ...info, slug: "sda", name: "SDA Hymnal" },
        { ...info, slug: "folder", name: "Hymn Folder" },
      ],
    })
    await act(async () => root.render(<SongsTab />))
    await act(() => songActions.search("amazing grace"))
    const empty = document.querySelector('[data-slot="empty-state"]')!
    expect(empty.textContent).toContain(
      "This looked in Hymn Folder only. Check the spelling, or look in All.",
    )
    const buttons = [...empty.querySelectorAll("button")]
    expect(buttons.map((b) => [b.textContent, b.dataset.variant])).toEqual([
      ["Look in All", "default"],
      ["Clear search", "secondary"],
    ])

    found.rows = [
      { id: 8, number: 8, title: "Found Hymn", collection: "SDA Hymnal", hymnalSlug: "sda" },
    ]
    try {
      await act(async () => buttons[0].click())
      expect(useSongStore.getState().selectedHymnal).toBeNull()
      expect(document.body.textContent).toContain("Found Hymn")
      expect(document.querySelector("input")!.value).toBe("amazing grace")
      expect(document.activeElement).toBe(document.querySelector("input"))
    } finally {
      found.rows = []
    }
  })

  it("offers no wider look when the hymnal picked is the only one on", async () => {
    await act(() => songActions.loadHymnals())
    useSongStore.setState({ selectedSong: null, selectedHymnal: "sda" })
    await act(async () => root.render(<SongsTab />))
    await act(() => songActions.search("amazing grace"))
    expect(document.body.textContent).toContain("Check the spelling or try another search.")
    expect(document.body.textContent).not.toContain("Look in All")
  })

  it("empties the field when something else asks for the whole list", async () => {
    vi.useFakeTimers()
    try {
      useSongStore.setState({ selectedSong: null })
      await act(async () => root.render(<SongsTab />))
      const field = document.querySelector("input")!
      type(field, "zzz")
      await act(() => vi.advanceTimersByTimeAsync(200))
      // As a hymnal just imported does.
      await act(() => songActions.search(""))
      expect(field.value).toBe("")
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ["types", () => type(document.querySelector("input")!, "grace")],
    [
      "goes back to the songs",
      () => document.querySelector<HTMLElement>('[aria-label="Back to the songs"]')!.click(),
    ],
  ])("keeps a song that comes late closed once the operator %s", async (_, leave) => {
    vi.useFakeTimers()
    let arrive!: (song: Song) => void
    found.song = new Promise<unknown>((r) => (arrive = r))
    try {
      await act(async () => root.render(<SongsTab />))
      const late = openSong("twi", TWI.id)
      act(leave)
      await act(async () => {
        arrive(TWI)
        await late
      })
      expect(useSongStore.getState().selectedSong).toBeNull()
    } finally {
      found.song = Promise.resolve(null)
      vi.useRealTimers()
    }
  })

  it("adds the open song again in another language, says so and leaves Preview alone", async () => {
    island.reset()
    await act(async () => root.render(<SongsTab />))
    const add = (label: string) =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === label)!
    await act(async () => add("Add to schedule").click())
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice).toMatchObject({
      title: "Added to the schedule",
      detail: "Test Hymn",
    })

    await act(async () => scheduleActions.cueSong({ ...SONG, id: 8, title: "Another" }, 1))
    const preview = useBroadcastStore.getState().preview
    await act(async () => useSongStore.getState().setDisplayMode("both"))
    await act(async () => add("Add again").click())
    const { items, cuedItem } = useScheduleStore.getState()
    // An item in one language names no mode.
    expect(items.map((i) => i.kind === "song" && i.displayMode)).toEqual([undefined, "both"])
    expect(cuedItem).toMatchObject({ songId: 8 })
    expect(useBroadcastStore.getState().preview).toBe(preview)
  })

  it("adds one copy on a double click", async () => {
    await act(async () => root.render(<SongsTab />))
    const add = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Add to schedule",
    )!
    for (const detail of [1, 2])
      await act(async () =>
        add.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })),
      )
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })

  it("names the Back button and says which language is on", async () => {
    await act(async () => root.render(<SongsTab />))
    const pressed = () =>
      [...document.querySelectorAll('[aria-label="Display language"] button')].map((b) =>
        b.getAttribute("aria-pressed"),
      )
    expect(pressed()).toEqual(["true", "false", "false"])
    const both = document.querySelector<HTMLElement>('[aria-label="Display language"]')!
    await act(async () => (both.lastElementChild as HTMLElement).click())
    expect(pressed()).toEqual(["false", "false", "true"])
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="Back to the songs"]')!.click(),
    )
    expect(useSongStore.getState().selectedSong).toBeNull()
  })

  it("takes In preview off the stanza when Preview is cleared", async () => {
    await act(async () => root.render(<SongsTab />))
    const stanza = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Refrain"))!

    await act(async () => stanza().click())
    expect(useBroadcastStore.getState().preview?.segments[0].text).toBe("ref a")
    expect(stanza().textContent).toContain("In preview")
    expect(stanza().className).toContain("border-sel-edge")

    // Clear preview, as the Preview header's button does.
    await act(async () => useBroadcastStore.getState().setPreview(null))
    expect(stanza().textContent).not.toContain("In preview")
    expect(stanza().className).not.toContain("border-sel-edge")
  })

  it("marks the stanza in Preview when the song theme adds a title slide", async () => {
    const base = BUILTIN_THEMES[1]
    const theme = { ...base, id: "song-title", song: { ...songDesignOf(base), titleSlide: true } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    try {
      await act(async () => root.render(<SongsTab />))
      const stanza = (label: string) =>
        [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))!
      // Slide 0 is the title, so the refrain is slide 2.
      await act(async () => scheduleActions.cueSong(SONG, 2))
      expect(useBroadcastStore.getState().preview?.segments[0].text).toBe("ref a")
      expect(stanza("Refrain").textContent).toContain("In preview")
      expect(stanza("Verse 1").textContent).not.toContain("In preview")
    } finally {
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("marks no part Live when the room sees a whole refrain the theme has since split", async () => {
    const LONG: Song = {
      ...SONG,
      sections: [SONG.sections[0], { ...SONG.sections[1], text: "ref a\nref b" }],
    }
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
    useSongStore.setState({ selectedSong: LONG, familySibling: null })
    const stop = startSongFollow()
    try {
      await act(async () => root.render(<SongsTab />))
      const stanza = (label: string) =>
        [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))!
      await act(async () => {
        scheduleActions.cueSong(LONG, 1)
        scheduleActions.commitLive()
      })
      expect(stanza("Refrain").textContent).toContain("Live")

      // One line a slide. The cursor sits on the refrain's first line, but the
      // room still sees both lines, so neither part is marked Live.
      await act(async () =>
        useBroadcastStore.setState({
          themes: [{ ...plain, song: { ...plain.song, linesPerSlide: 1 } }],
        }),
      )
      expect(stanza("Refrain a").textContent).not.toContain("Live")
      expect(stanza("Refrain b").textContent).not.toContain("Live")
      expect(stanza("Refrain a").className).not.toContain("border-live")
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })
})
