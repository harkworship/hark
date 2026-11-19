import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  Song,
  Verse,
  ScriptureScheduleItem,
  SongScheduleItem,
  Presentation,
  Slide,
  PresentationScheduleItem,
} from "@/types"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import {
  useScheduleStore,
  scheduleActions,
  programShows,
  songSlides,
  startSongFollow,
} from "./schedule-store"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { useBroadcastStore } from "./broadcast-store"
import { usePresentationStore } from "./presentation-store"
import { island } from "@/engine/island"

const SONG: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a\nline b" },
    { position: 1, label: "Refrain", kind: "refrain", text: "ref a\nref b" },
    { position: 2, label: "Verse 2", kind: "verse", text: "line c" },
  ],
}

// Twi sibling of SONG. It is one verse short on purpose (verse, chorus), so
// ordinal pairing leaves SONG's second verse with no counterpart and a null tail.
const SIBLING: Song = {
  id: 99,
  number: 7,
  title: "Twi Hymn",
  collection: "Twi Hymnal",
  hymnalSlug: "twi",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "twi a\ntwi b" },
    { position: 1, label: "Refrain", kind: "refrain", text: "twi ref" },
  ],
}

const VERSE: Verse = {
  id: 1,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: 16,
  text: "For God so loved the world",
}

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue(undefined)
  useScheduleStore.setState({
    items: [],
    activeItemId: null,
    highlightedId: null,
    cuedItem: null,
    cuedIndex: 0,
    liveItem: null,
    liveSlideIndex: 0,
  })
  useBroadcastStore.setState({ preview: null, program: null })
})

describe("schedule live flow", () => {
  it("cueSong stages to Preview only and nothing goes live", () => {
    scheduleActions.cueSong(SONG, 0)
    expect(useScheduleStore.getState().cuedItem?.kind).toBe("song")
    expect(useBroadcastStore.getState().preview).not.toBeNull()
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
  })

  it("Take sends the cued song live → it becomes the live item (strip can show it)", () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    const s = useScheduleStore.getState()
    expect(s.liveItem?.kind).toBe("song")
    expect((s.liveItem as { songId: number }).songId).toBe(7)
    expect(s.liveSlideIndex).toBe(0)
    expect(useBroadcastStore.getState().program?.reference).toContain("Verse 1")
  })

  it("liveAdvance steps the live song's stanzas", () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    scheduleActions.liveAdvance(1)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
    expect(useBroadcastStore.getState().program?.reference).toContain("Refrain")
    scheduleActions.liveAdvance(1)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
    // Past the last stanza. An ephemeral live item has no schedule neighbour, so it stays put.
    scheduleActions.liveAdvance(1)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
  })

  it("steps through the song theme's title and split slides, as the strip shows them", () => {
    const base = BUILTIN_THEMES[1]
    const theme = {
      ...base,
      id: "song-split",
      song: { ...songDesignOf(base), titleSlide: true, linesPerSlide: 1 },
    }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    try {
      const strip = songSlides(SONG).map((s) => s.label)
      expect(strip).toEqual(["Title", "Verse 1a", "Verse 1b", "Refrain a", "Refrain b", "Verse 2"])
      scheduleActions.cueSong(SONG, 0)
      scheduleActions.commitLive()
      const shown = [useBroadcastStore.getState().program?.song?.label]
      for (let i = 1; i < strip.length; i++) {
        scheduleActions.liveAdvance(1)
        shown.push(useBroadcastStore.getState().program?.song?.label)
      }
      expect(shown).toEqual(strip)
      expect(useBroadcastStore.getState().program?.segments[0]?.text).toBe("line c")
      scheduleActions.liveAdvance(-1)
      expect(useBroadcastStore.getState().program?.segments[0]?.text).toBe("ref b")
    } finally {
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps a live and cued hymn's place when its slide settings are saved", () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
    const stop = startSongFollow()
    try {
      // Live on the refrain, the second verse cued.
      scheduleActions.cueSong(SONG, 1)
      scheduleActions.commitLive()
      scheduleActions.cueSong(SONG, 2)
      expect(useBroadcastStore.getState().program?.song?.label).toBe("Refrain")

      // The Song designer saves a title slide and one line a slide.
      const split = {
        ...plain,
        song: { ...plain.song, titleSlide: true, linesPerSlide: 1 },
      }
      useBroadcastStore.setState({ themes: [split] })
      const st = useScheduleStore.getState()
      const labels = songSlides(SONG).map((x) => x.label)
      expect(labels[st.liveSlideIndex]).toBe("Refrain a")
      expect(labels[st.cuedIndex]).toBe("Verse 2")
      // Next airs the words after the refrain's first part, not a verse.
      scheduleActions.liveAdvance(1)
      expect(useBroadcastStore.getState().program?.song?.label).toBe("Refrain b")

      // And back: the title slide goes, and the part goes back to its section.
      useBroadcastStore.setState({ themes: [plain] })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
      expect(useScheduleStore.getState().cuedIndex).toBe(2)
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("Preview and Take agree on a cued hymn after its slide settings are saved", () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
    const stop = startSongFollow()
    const bs = () => useBroadcastStore.getState()
    try {
      // Verse 2 cued. Then the Song designer saves a title slide.
      scheduleActions.cueSong(SONG, 2)
      expect(bs().preview?.song?.label).toBe("Verse 2")
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, titleSlide: true } }],
      })
      expect(bs().preview?.song?.label).toBe("Verse 2")
      scheduleActions.commitLive()
      expect(bs().program?.song?.label).toBe("Verse 2")
      expect(bs().program).toEqual(bs().preview)

      // Verse 1 cued, then one line a slide: Preview shows the part that airs.
      scheduleActions.cueSong(SONG, 1)
      expect(bs().preview?.song?.label).toBe("Verse 1")
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, titleSlide: true, linesPerSlide: 1 } }],
      })
      expect(bs().preview?.segments.map((x) => x.text)).toEqual(["line a"])
      const shown = bs().preview
      scheduleActions.commitLive()
      expect(bs().program).toEqual(shown)
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("leaves Preview alone after a save when it no longer shows the cued hymn", () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
    const stop = startSongFollow()
    const bs = () => useBroadcastStore.getState()
    try {
      scheduleActions.cueSong(SONG, 2)
      // Other words go to Preview while the hymn stays cued.
      const other = { ...bs().preview!, reference: "John 3:16" }
      bs().setPreview(other)
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, titleSlide: true } }],
      })
      expect(bs().preview).toEqual(other)
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("clicking a strip slide moves the live program", () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.commitLive()
    scheduleActions.selectSlide(2)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
    expect(useBroadcastStore.getState().program?.reference).toContain("Verse 2")
  })

  it("a single verse goes live as a one-slide item (no stepping)", () => {
    scheduleActions.cueVerse(VERSE, "John 3:16")
    scheduleActions.commitLive()
    const s = useScheduleStore.getState()
    expect(s.liveItem?.kind).toBe("scripture")
    expect(useBroadcastStore.getState().program?.reference).toContain("John 3:16")
    scheduleActions.liveAdvance(1)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(0)
  })

  it("auto-advances across schedule items at a song's end", () => {
    useScheduleStore.getState().addSong(SONG)
    useScheduleStore.getState().addScripture([VERSE], "John 3:16")
    const [songItem] = useScheduleStore.getState().items
    scheduleActions.takeItem(songItem.id) // song live at stanza 0
    scheduleActions.liveAdvance(1) // refrain
    scheduleActions.liveAdvance(1) // verse 2 (last stanza)
    scheduleActions.liveAdvance(1) // past end → next schedule item (the verse)
    expect(useScheduleStore.getState().liveItem?.kind).toBe("scripture")
    expect(useBroadcastStore.getState().program?.reference).toContain("John 3:16")
  })
})

describe("on air", () => {
  const liveOnAir = () =>
    programShows(useBroadcastStore.getState(), useScheduleStore.getState().liveItem)

  beforeEach(() => {
    useBroadcastStore.getState().clearProgram()
    scheduleActions.cueSong(SONG, 1)
    scheduleActions.commitLive()
  })

  it("is on air once the song is taken", () => {
    expect(liveOnAir()).toBe(true)
  })

  it("goes off air on Black but keeps the cursor, and comes back on restore", () => {
    useBroadcastStore.getState().toggleBlack()
    expect(liveOnAir()).toBe(false)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
    useBroadcastStore.getState().toggleBlack()
    expect(liveOnAir()).toBe(true)
  })

  it("goes off air on Clear and while a countdown runs", () => {
    useBroadcastStore.getState().clearProgram()
    expect(liveOnAir()).toBe(false)
    expect(useScheduleStore.getState().liveItem?.kind).toBe("song")

    scheduleActions.commitLive()
    useBroadcastStore
      .getState()
      .startCountdown({ endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" })
    expect(liveOnAir()).toBe(false)
  })

  it("is not on air when only cued", () => {
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.getState().setLive(null, 0)
    scheduleActions.cueSong(SONG, 0)
    expect(liveOnAir()).toBe(false)
  })
})

describe("addSong hymnal-aware dedup", () => {
  const SONG_B: Song = {
    ...SONG,
    id: 7,
    hymnalSlug: "popular",
    collection: "Popular Hymns",
    title: "Test Hymn (popular)",
  }

  it("adding the same songId from a different hymnal creates two schedule items", () => {
    useScheduleStore.getState().addSong(SONG) // sda / 7
    useScheduleStore.getState().addSong(SONG_B) // popular / 7
    expect(useScheduleStore.getState().items).toHaveLength(2)
  })

  it("adding the same songId + hymnal twice is a no-op (dedup)", () => {
    useScheduleStore.getState().addSong(SONG)
    useScheduleStore.getState().addSong(SONG)
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })
})

describe("addSong confidence", () => {
  it("defaults item confidence to 1 when no opt is given", () => {
    useScheduleStore.getState().addSong(SONG)
    expect(useScheduleStore.getState().items[0].confidence).toBe(1)
  })

  it("stores an explicit confidence from opts", () => {
    useScheduleStore.getState().addSong(SONG, { source: "ai-direct", confidence: 0.42 })
    const [item] = useScheduleStore.getState().items
    expect(item.confidence).toBe(0.42)
    expect(item.source).toBe("ai-direct")
  })
})

describe("bilingual display snapshot", () => {
  it("cueSong with opts snapshots displayMode + ordinal pairedSections (mismatch tail null)", () => {
    scheduleActions.cueSong(SONG, 0, { displayMode: "both", sibling: SIBLING })
    const cued = useScheduleStore.getState().cuedItem as SongScheduleItem
    expect(cued.displayMode).toBe("both")
    expect(cued.pairedLabel).toBe("Twi Hymnal")
    // One entry per primary section, in order; the tail (SONG's 2nd verse) has
    // no sibling counterpart.
    expect(cued.pairedSections).toHaveLength(SONG.sections.length)
    expect(cued.pairedSections?.[0]?.text).toBe("twi a\ntwi b") // Verse 1 ↔ Verse 1
    expect(cued.pairedSections?.[1]?.text).toBe("twi ref") // Refrain ↔ Refrain (chorus bucket)
    expect(cued.pairedSections?.[2]).toBeNull() // Verse 2 → no counterpart
  })

  it("Take carries the snapshot into the live Program (bilingual goes live, not just Preview)", () => {
    scheduleActions.cueSong(SONG, 0, { displayMode: "secondary", sibling: SIBLING })
    scheduleActions.commitLive()
    // "secondary" swaps the words to the sibling stanza but keeps the original
    // reference line (numbers are shared across a family).
    const program = useBroadcastStore.getState().program
    expect(program?.reference).toContain("Verse 1")
    expect(program?.segments[0]?.text).toBe("twi a\ntwi b")
  })

  it("addSong path snapshots the pairing when mode is 'both'", () => {
    useScheduleStore.getState().addSong(SONG, { displayMode: "both", sibling: SIBLING })
    const item = useScheduleStore.getState().items[0] as SongScheduleItem
    expect(item.displayMode).toBe("both")
    expect(item.pairedSections).toHaveLength(SONG.sections.length)
    expect(item.pairedSections?.[2]).toBeNull()
    expect(item.pairedLabel).toBe("Twi Hymnal")
  })

  it("mode 'primary' leaves the bilingual fields absent (undefined, not null)", () => {
    scheduleActions.cueSong(SONG, 0, { displayMode: "primary", sibling: SIBLING })
    const cued = useScheduleStore.getState().cuedItem as SongScheduleItem
    expect(cued.displayMode).toBeUndefined()
    expect(cued.pairedSections).toBeUndefined()
    expect(cued.pairedLabel).toBeUndefined()
  })

  it("no sibling → fields absent even when a non-primary mode is requested", () => {
    scheduleActions.cueSong(SONG, 0, { displayMode: "both", sibling: null })
    const cued = useScheduleStore.getState().cuedItem as SongScheduleItem
    expect(cued.displayMode).toBeUndefined()
    expect(cued.pairedSections).toBeUndefined()
  })
})

describe("scripture passages", () => {
  const v = (verse: number, text = `verse ${verse}`): Verse => ({
    ...VERSE,
    id: verse,
    verse,
    text,
  })

  it("addScripture stages a multi-verse passage as one item", () => {
    useScheduleStore.getState().addScripture([v(16), v(17), v(18)], "John 3:16–18")
    const items = useScheduleStore.getState().items
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe("scripture")
    expect((items[0] as ScriptureScheduleItem).verses.map((x) => x.verse)).toEqual([16, 17, 18])
    expect((items[0] as ScriptureScheduleItem).reference).toBe("John 3:16–18")
  })

  it("dedups a passage added with the same range twice", () => {
    useScheduleStore.getState().addScripture([v(16), v(17), v(18)], "John 3:16–18")
    useScheduleStore.getState().addScripture([v(16), v(17), v(18)], "John 3:16–18")
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })

  it("findDuplicateScripture finds a verse inside a passage", () => {
    useScheduleStore.getState().addScripture([v(16), v(17), v(18)], "John 3:16–18")
    expect(useScheduleStore.getState().findDuplicateScripture(43, 3, 17)).toBe(0)
    expect(useScheduleStore.getState().findDuplicateScripture(43, 3, 99)).toBe(-1)
  })
})

describe("updatePresentationItem", () => {
  const slide = (id: string, text: string): Slide => ({
    id,
    background: { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [
      {
        id: `${id}-t`,
        type: "text",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        rotation: 0,
        opacity: 1,
        zIndex: 1,
        text,
        fontFamily: "Inter",
        fontSize: 52,
        fontWeight: 400,
        color: "#fff",
        italic: false,
        underline: false,
        align: "left",
        vAlign: "middle",
        lineHeight: 1.3,
        letterSpacing: 0,
        list: "none",
        shadow: null,
        outline: null,
      },
    ],
  })

  const deck = (id: string, title: string, slides: Slide[]): Presentation => ({
    id,
    title,
    size: { w: 1920, h: 1080 },
    master: {
      background: { type: "solid", color: "#000", gradient: null, image: null },
      elements: [],
      textDefaults: {},
      shapeDefaults: {},
    },
    slides,
    createdAt: 0,
    updatedAt: 0,
  })

  it("updates slides + title in place, preserving the schedule item id", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))
    const before = useScheduleStore.getState().items[0] as PresentationScheduleItem
    const itemId = before.id

    const ok = useScheduleStore
      .getState()
      .updatePresentationItem("d1", [slide("s2", "new")], "New Title")
    expect(ok).toBe(true)

    const after = useScheduleStore.getState().items[0] as PresentationScheduleItem
    expect(after.id).toBe(itemId)
    expect(after.title).toBe("New Title")
    expect(after.slides).toHaveLength(1)
    expect(after.slides[0].id).toBe("s2")
  })

  it("returns false and leaves items untouched when no item carries that id", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))
    const itemsBefore = useScheduleStore.getState().items

    const ok = useScheduleStore.getState().updatePresentationItem("missing", [], "x")
    expect(ok).toBe(false)
    expect(useScheduleStore.getState().items).toBe(itemsBefore)
  })

  it("refreshes liveItem/cuedItem when they reference the same presentationId", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))
    const item = useScheduleStore.getState().items[0]
    useScheduleStore.getState().setLive(item, 0)
    useScheduleStore.getState().setCued(item, 0)

    useScheduleStore.getState().updatePresentationItem("d1", [slide("s2", "new")], "New Title")

    const s = useScheduleStore.getState()
    expect((s.liveItem as PresentationScheduleItem).title).toBe("New Title")
    expect((s.liveItem as PresentationScheduleItem).slides[0].id).toBe("s2")
    expect((s.cuedItem as PresentationScheduleItem).title).toBe("New Title")
    expect((s.cuedItem as PresentationScheduleItem).slides[0].id).toBe("s2")
  })

  describe("hidden slides", () => {
    const aired = () =>
      invokeMock.mock.calls
        .filter(([cmd]) => cmd === "set_live_output")
        .map(([, arg]) => (arg as { payload: { slide: Slide | null } }).payload.slide)

    beforeEach(() => {
      useBroadcastStore.getState().clearProgram()
      invokeMock.mockClear()
      const n = island.get().notice
      if (n) island.clearNotice(n.id)
    })

    it("airs nothing from a deck whose only slide is hidden, and says why", () => {
      const only = { ...slide("s1", "secret"), hidden: true }
      scheduleActions.cuePresentation(deck("d1", "Notices", [only]), 0)
      scheduleActions.commitLive()
      expect(useBroadcastStore.getState().programSlide).toBeNull()
      expect(aired().filter(Boolean)).toEqual([])
      expect(island.get().notice).toMatchObject({
        tone: "warn",
        title: "Nothing to show from Notices",
      })
    })

    it("skips a hidden slide even in an item saved before it was hidden", () => {
      const hidden = { ...slide("s1", "secret"), hidden: true }
      useScheduleStore.getState().addPresentation(deck("d1", "Deck", [slide("s0", "first")]))
      // An older schedule kept the slide; it was hidden in the Studio since.
      useScheduleStore
        .getState()
        .updatePresentationItem("d1", [hidden, slide("s2", "shown")], "Deck")
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      const live = useBroadcastStore.getState().programSlide
      expect(live?.elements.map((e) => e.id)).toEqual(["s2-t"])
      scheduleActions.nextSlide()
      expect(useBroadcastStore.getState().programSlide?.elements.map((e) => e.id)).toEqual(["s2-t"])
      expect(aired().some((x) => x?.elements.some((e) => e.id === "s1-t"))).toBe(false)
    })

    it("spends Next only on builds that show", () => {
      const click = { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" } as const
      const base = slide("s1", "one")
      const built: Slide = {
        ...base,
        elements: [
          { ...base.elements[0], animation: click },
          { ...base.elements[0], id: "s1-hidden", hidden: true, animation: click },
        ],
      }
      scheduleActions.cuePresentation(deck("d1", "Deck", [built, slide("s2", "two")]), 0)
      scheduleActions.commitLive()
      const live = () => useBroadcastStore.getState()
      expect(live().programSlide?.elements[0].id).toBe("s1-t")
      expect(live().programBuildStep).toBe(0)
      scheduleActions.nextSlide()
      expect(live().programBuildStep).toBe(1)
      expect(live().programSlide?.elements[0].id).toBe("s1-t")
      // The hidden build would have taken this press before.
      scheduleActions.nextSlide()
      expect(live().programSlide?.elements.map((e) => e.id)).toEqual(["s2-t"])
    })
  })

  describe("a deck edited in the Studio after it was scheduled", () => {
    const shown = () => useBroadcastStore.getState().programSlide?.elements.map((e) => e.id) ?? null
    const itemFor = (deckId: string) =>
      useScheduleStore
        .getState()
        .items.find((i) => i.kind === "presentation" && i.presentationId === deckId)!.id

    beforeEach(() => {
      useBroadcastStore.getState().clearProgram()
      usePresentationStore.setState({ items: [] })
    })

    it("airs the deck as saved: a slide hidden since is skipped", () => {
      const d = deck("d1", "Notices", [slide("s1", "one"), slide("s2", "two")])
      usePresentationStore.getState().upsert(d)
      useScheduleStore.getState().addPresentation(d)

      // Hide the first slide in the Studio and save.
      const ps = usePresentationStore.getState()
      ps.openEditor("d1")
      usePresentationStore.setState({
        draft: { ...d, slides: [{ ...d.slides[0], hidden: true }, d.slides[1]] },
      })
      usePresentationStore.getState().saveEditor()
      usePresentationStore.getState().closeEditor()

      scheduleActions.takeItem(itemFor("d1"))
      expect(shown()).toEqual(["s2-t"])
      expect(useScheduleStore.getState().liveItem).toMatchObject({ slides: [{ id: "s2" }] })
    })

    it("falls back to the scheduled copy when the deck is gone", () => {
      const d = deck("d1", "Notices", [slide("s1", "one")])
      useScheduleStore.getState().addPresentation(d)
      scheduleActions.takeItem(itemFor("d1"))
      expect(shown()).toEqual(["s1-t"])
    })

    it("steps over a deck with every slide hidden, both ways", () => {
      const a = deck("a", "A", [slide("a1", "a")])
      const empty = deck("e", "Empty", [slide("e1", "e")])
      const b = deck("b", "B", [slide("b1", "b")])
      for (const d of [a, empty, b]) {
        usePresentationStore.getState().upsert(d)
        useScheduleStore.getState().addPresentation(d)
      }
      // Every slide of the middle deck is hidden after it was scheduled.
      usePresentationStore
        .getState()
        .upsert({ ...empty, slides: [{ ...empty.slides[0], hidden: true }] })

      scheduleActions.takeItem(itemFor("a"))
      expect(shown()).toEqual(["a1-t"])
      scheduleActions.nextSlide()
      expect(shown()).toEqual(["b1-t"])
      expect(useScheduleStore.getState().liveItem?.id).toBe(itemFor("b"))
      scheduleActions.prevSlide()
      expect(shown()).toEqual(["a1-t"])
      expect(useScheduleStore.getState().liveItem?.id).toBe(itemFor("a"))
    })
  })

  it("does not touch non-presentation items", () => {
    useScheduleStore.getState().addSong(SONG)
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))

    useScheduleStore.getState().updatePresentationItem("d1", [slide("s2", "new")], "New Title")

    const items = useScheduleStore.getState().items
    expect(items[0].kind).toBe("song")
    expect((items[0] as SongScheduleItem).title).toBe("Test Hymn")
  })
})
