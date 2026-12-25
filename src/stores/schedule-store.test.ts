import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
// Tests have no canvas to measure hymn words with. Here a square screen, Word
// size at 150% or more, or a wider font that loaded late, holds one line a
// slide in each language, and a wide screen holds any section, so the auto
// split shows.
const { fonts, cut } = vi.hoisted(() => ({
  fonts: { generation: 0, wide: false, loaded: new Set<() => void>() },
  // Frames a test says run off the bottom of the screen.
  cut: new Set<unknown>(),
}))
vi.mock("@/lib/measure-canvas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/measure-canvas")>()),
  fontGeneration: () => fonts.generation,
  onFontsLoaded: (listener: () => void) => {
    fonts.loaded.add(listener)
    return () => {
      fonts.loaded.delete(listener)
    }
  },
  makeSongFits:
    (theme: BroadcastTheme, _large?: boolean, words = 1) =>
    (render: VerseRenderData): boolean =>
      (theme.resolution.width >= theme.resolution.height * 1.5 && words < 1.5 && !fonts.wide) ||
      [render.segments, render.secondary?.segments ?? []].every(
        (block) => block.flatMap((g) => g.text.split("\n")).length <= 1,
      ),
  // With Auto-fit off, two lines run off the bottom of a square screen.
  frameRunsOver: (theme: BroadcastTheme, frame: VerseRenderData) =>
    cut.has(frame) ||
    (theme.song?.autoFit === false &&
      theme.resolution.width < theme.resolution.height * 1.5 &&
      frame.segments.flatMap((g) => g.text.split("\n")).length > 1),
}))

/** A wider web font finishes loading, as `document.fonts` would tell Hark. */
function loadWideFont() {
  fonts.wide = true
  fonts.generation++
  for (const listener of [...fonts.loaded]) listener()
}

import {
  useScheduleStore,
  scheduleActions,
  programShows,
  songSlides,
  startSongFollow,
  programSourceKey,
  startDeckFollow,
} from "./schedule-store"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { useBroadcastStore } from "./broadcast-store"
import { useBibleStore } from "./bible-store"
import { usePresentationStore } from "./presentation-store"
import { island, SETTLE_MS } from "@/engine/island"
import { comingUp, computeNextTarget } from "@/lib/stage-sync"
import { snapshot } from "@/engine/remote-snapshot"
import { useSettingsStore } from "./settings-store"
import { slidesForItem } from "@/lib/schedule-slides"
import { useOutputStore } from "./output-store"
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"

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
  invokeMock.mockImplementation((cmd) => Promise.resolve(cmd === "get_chapter" ? [] : undefined))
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
  // A cued deck reads its slides from the library when it is there.
  usePresentationStore.setState(usePresentationStore.getInitialState(), true)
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

  it("Clear preview drops the cue along with what Preview shows", () => {
    scheduleActions.cueSong(SONG, 0)
    scheduleActions.clearCue()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("Take airs nothing while Preview is empty, even with a cue left over", () => {
    scheduleActions.cueSong(SONG, 0)
    useBroadcastStore.getState().setPreview(null)
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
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

  it("splits an open song once to list its slides and cue one", () => {
    // The Songs panel lists the slides, then a click cues one. Both read the
    // same split, so a long hymn is measured once.
    const listed = songSlides(SONG)
    expect(songSlides(SONG)[1].render).toBe(listed[1].render)
    scheduleActions.cueSong(SONG, 1)
    expect(useBroadcastStore.getState().preview).toBe(listed[1].render)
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

      // And back: the title slide goes, and the part goes back to its section.
      useBroadcastStore.setState({ themes: [plain] })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
      expect(useScheduleStore.getState().cuedIndex).toBe(2)

      // The room still sees the whole refrain, so Next airs the verse after
      // it, not the refrain's second line again.
      useBroadcastStore.setState({ themes: [split] })
      scheduleActions.liveAdvance(1)
      expect(useBroadcastStore.getState().program?.song?.label).toBe("Verse 2")
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps the title on screen when the title slide goes and comes back", () => {
    const base = BUILTIN_THEMES[1]
    const titled = { ...base, id: "song-titled", song: { ...songDesignOf(base), titleSlide: true } }
    const plain = { ...titled, song: { ...titled.song, titleSlide: false } }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [titled], songThemeId: titled.id })
    const stop = startSongFollow()
    try {
      scheduleActions.cueSong(SONG, 0)
      scheduleActions.commitLive()
      expect(useBroadcastStore.getState().program?.song?.kind).toBe("title")
      useBroadcastStore.setState({ themes: [plain] })
      useBroadcastStore.setState({ themes: [titled] })
      // The room still sees the title, so Next airs the first verse.
      expect(useScheduleStore.getState().liveSlideIndex).toBe(0)
      expect(computeNextTarget()?.slide.label).toBe("Verse 1")
      scheduleActions.liveAdvance(1)
      expect(useBroadcastStore.getState().program?.song?.label).toBe("Verse 1")
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps Preview on a cued title when the title slide goes and comes back", () => {
    const base = BUILTIN_THEMES[1]
    const titled = { ...base, id: "song-titled", song: { ...songDesignOf(base), titleSlide: true } }
    const plain = { ...titled, song: { ...titled.song, titleSlide: false } }
    const before = useBroadcastStore.getState()
    const cued = () => useBroadcastStore.getState().preview?.song
    useBroadcastStore.setState({ themes: [titled], songThemeId: titled.id })
    const stop = startSongFollow()
    try {
      scheduleActions.cueSong(SONG, 0)
      expect(cued()?.kind).toBe("title")
      // No title slide: Preview shows the first verse in its place.
      useBroadcastStore.setState({ themes: [plain] })
      expect(cued()?.label).toBe("Verse 1")
      // The title slide is back, and so is the title the operator cued.
      useBroadcastStore.setState({ themes: [titled] })
      expect(cued()?.kind).toBe("title")
      expect(useScheduleStore.getState().cuedIndex).toBe(0)
      scheduleActions.commitLive()
      expect(useBroadcastStore.getState().program?.song?.kind).toBe("title")
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps a live and cued hymn's place when the main screen changes shape", () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const before = useBroadcastStore.getState()
    const screen = (width: number, height: number) =>
      useOutputStore.setState({
        monitor: { name: "Projector", position: { x: 0, y: 0 }, size: { width, height } },
      })
    useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
    screen(1920, 1080)
    const stop = startSongFollow()
    try {
      // Live on the refrain, the second verse cued.
      scheduleActions.cueSong(SONG, 1)
      scheduleActions.commitLive()
      scheduleActions.cueSong(SONG, 2)

      // A square projector: every two-line section splits.
      screen(1080, 1080)
      const labels = songSlides(SONG).map((x) => x.label)
      expect(labels).toEqual(["Verse 1a", "Verse 1b", "Refrain a", "Refrain b", "Verse 2"])
      const st = useScheduleStore.getState()
      expect(labels[st.liveSlideIndex]).toBe("Refrain a")
      expect(labels[st.cuedIndex]).toBe("Verse 2")
      expect(useBroadcastStore.getState().preview?.song?.label).toBe("Verse 2")

      // Back to wide: the part goes back to its whole section.
      screen(1920, 1080)
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
      expect(useScheduleStore.getState().cuedIndex).toBe(2)

      // Square again. The room still sees the whole refrain, so Previous airs
      // the line before it.
      screen(1080, 1080)
      scheduleActions.liveAdvance(-1)
      expect(useBroadcastStore.getState().program?.song?.label).toBe("Verse 1b")
    } finally {
      stop()
      useOutputStore.setState({ monitor: null })
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  it("keeps the room's words when a hymn's lines are split another way", () => {
    const base = BUILTIN_THEMES[1]
    const two = {
      ...base,
      id: "song-two",
      song: { ...songDesignOf(base), titleSlide: false, linesPerSlide: 2 },
    }
    const long: Song = {
      ...SONG,
      sections: [
        { position: 0, label: "Verse 1", kind: "verse", text: "line a\nline b\nline c\nline d" },
        { position: 1, label: "Verse 2", kind: "verse", text: "line e" },
      ],
    }
    const before = useBroadcastStore.getState()
    useBroadcastStore.setState({ themes: [two], songThemeId: two.id })
    const stop = startSongFollow()
    const bs = () => useBroadcastStore.getState()
    try {
      // Lines c and d on screen.
      scheduleActions.cueSong(long, 1)
      scheduleActions.commitLive()
      expect(bs().program?.segments.map((x) => x.text)).toEqual(["line c\nline d"])

      // One line a slide: the cursor sits on line c, and the room has seen
      // line d too, so Next airs line e. It never airs line d again, or takes
      // the room back to line b.
      useBroadcastStore.setState({ themes: [{ ...two, song: { ...two.song, linesPerSlide: 1 } }] })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
      // The room still sees the hymn, so its row stays red.
      const { liveItem, liveSlideIndex } = useScheduleStore.getState()
      expect(programShows(bs(), liveItem, liveSlideIndex)).toBe(true)
      scheduleActions.liveAdvance(1)
      expect(bs().program?.segments.map((x) => x.text)).toEqual(["line e"])

      // Back to two lines a slide from line e: the part that holds it.
      useBroadcastStore.setState({ themes: [two] })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
    } finally {
      stop()
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    }
  })

  describe("after a hymn is split again", () => {
    const base = BUILTIN_THEMES[1]
    const plain = { ...base, id: "song-plain", song: { ...songDesignOf(base), titleSlide: false } }
    const OTHER: Song = {
      ...SONG,
      id: 8,
      number: 8,
      title: "Other Hymn",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "other a\nother b" }],
    }
    const bs = () => useBroadcastStore.getState()
    const words = () => bs().program?.segments.map((x) => x.text)
    const screen = (width: number, height: number) =>
      useOutputStore.setState({
        monitor: { name: "Projector", position: { x: 0, y: 0 }, size: { width, height } },
      })
    let before: ReturnType<typeof useBroadcastStore.getState>
    let stop = () => {}
    beforeEach(() => {
      before = bs()
      useBroadcastStore.setState({ themes: [plain], songThemeId: plain.id })
      screen(1920, 1080)
      stop = startSongFollow()
    })
    afterEach(() => {
      stop()
      cut.clear()
      // The narrow font coming back is a font change too, or a split made
      // with the wide one would be kept for the next test.
      if (fonts.wide) fonts.generation++
      fonts.wide = false
      useSettingsStore.setState({ wordSize: 100 })
      useOutputStore.setState({ monitor: null })
      useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
    })

    it("keeps Preview on the cued line when Word size goes down and back up", () => {
      const cuedWords = () => bs().preview?.segments.map((x) => x.text)
      useSettingsStore.setState({ wordSize: 200 })
      // 200%: one line a slide. Refrain b is cued.
      scheduleActions.cueSong(SONG, 3)
      expect(cuedWords()).toEqual(["ref b"])

      // 100%: Preview shows the whole refrain, which holds that line.
      useSettingsStore.setState({ wordSize: 100 })
      expect(cuedWords()).toEqual(["ref a\nref b"])

      // Back to 200%: Preview goes back to the line the operator cued.
      useSettingsStore.setState({ wordSize: 200 })
      expect(cuedWords()).toEqual(["ref b"])
      expect(useScheduleStore.getState().cuedIndex).toBe(3)
    })

    it("lets go of the cued line once the cued hymn itself changes", () => {
      const cuedWords = () => bs().preview?.segments.map((x) => x.text)
      useSettingsStore.setState({ wordSize: 200 })
      scheduleActions.cueSong(SONG, 3)
      useSettingsStore.setState({ wordSize: 100 })
      expect(cuedWords()).toEqual(["ref a\nref b"])
      // A new copy of the cued hymn replaces it without a new cue, as an edit
      // would. The line held for the old copy goes with it, and Preview
      // follows the words it shows.
      const cued = useScheduleStore.getState().cuedItem!
      useScheduleStore.setState({ cuedItem: { ...cued } })
      useSettingsStore.setState({ wordSize: 200 })
      expect(cuedWords()).toEqual(["ref a"])
    })

    it("lets go of the cued line once the operator cues another slide", () => {
      const cuedWords = () => bs().preview?.segments.map((x) => x.text)
      useSettingsStore.setState({ wordSize: 200 })
      scheduleActions.cueSong(SONG, 3)
      useSettingsStore.setState({ wordSize: 100 })
      // The operator clicks the whole refrain in Preview's strip.
      scheduleActions.cueSong(SONG, 1)
      useSettingsStore.setState({ wordSize: 200 })
      expect(cuedWords()).toEqual(["ref a"])
    })

    it("airs the line the room hasn't seen when Word size goes down", () => {
      // 200%: one line a slide, and the refrain's first line is on screen.
      useSettingsStore.setState({ wordSize: 200 })
      scheduleActions.cueSong(SONG, 2)
      scheduleActions.commitLive()
      expect(words()).toEqual(["ref a"])

      // 100%: the refrain is one slide again. Next airs it whole, so the room
      // gets its second line instead of skipping to the next verse.
      useSettingsStore.setState({ wordSize: 100 })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["ref a\nref b"])
    })

    // Two lines against five in the other language.
    const short: Song = {
      ...SONG,
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "one\ntwo" }],
    }
    const twi: Song = {
      ...SIBLING,
      sections: [
        {
          position: 0,
          label: "Verse 1",
          kind: "verse",
          text: "twi a\ntwi b\ntwi c\ntwi d\ntwi e",
        },
      ],
    }

    it("airs a line of either language the room hasn't seen when a two-language hymn splits again", () => {
      // Three lines a slide.
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, linesPerSlide: 3 } }],
      })
      scheduleActions.cueSong(short, 0, { displayMode: "both", sibling: twi })
      scheduleActions.commitLive()
      const twiWords = () => bs().program?.secondary?.segments.map((x) => x.text)
      expect(words()).toEqual(["one"])
      expect(twiWords()).toEqual(["twi a\ntwi b\ntwi c"])

      // 200%: one line a slide in each language, five slides. The room has
      // seen "one" and three Twi lines, but not "two", so Next airs it.
      useSettingsStore.setState({ wordSize: 200 })
      expect(computeNextTarget()?.slide.render.segments.map((x) => x.text)).toEqual(["two"])
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["two"])
      expect(twiWords()).toEqual(["twi b"])
    })

    it("gives the stage and phones the words of a part in the second language alone", () => {
      // One line a slide: the last three parts hold only Twi.
      useSettingsStore.setState({ wordSize: 200 })
      scheduleActions.cueSong(short, 0, { displayMode: "both", sibling: twi })
      scheduleActions.commitLive()
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["two"])
      expect(comingUp().next?.text).toBe("twi c")
      expect(snapshot().next?.text).toBe("twi c")
      scheduleActions.liveAdvance(1)
      expect(snapshot().live?.text).toBe("twi c")
    })

    it("follows a part in the second language alone to the slide that starts with it", () => {
      useSettingsStore.setState({ wordSize: 200 })
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, linesPerSlide: 2 } }],
      })
      scheduleActions.cueSong(short, 2, { displayMode: "both", sibling: twi })
      scheduleActions.commitLive()
      expect(snapshot().live?.text).toBe("twi c")
      // Two lines a slide: Twi c and d are the second of three slides now.
      useSettingsStore.setState({ wordSize: 100 })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
    })

    it("goes on from the top of a fixed-size hymn the square screen cuts off", () => {
      useBroadcastStore.setState({
        themes: [{ ...plain, song: { ...plain.song, autoFit: false } }],
      })
      scheduleActions.cueSong(SONG, 0)
      scheduleActions.commitLive()
      expect(words()).toEqual(["line a\nline b"])

      // Square: the verse on screen runs off the bottom, and no one knows how
      // much of it the room saw. Next airs it again from its first line, then
      // line b, rather than the refrain.
      screen(1080, 1080)
      expect(computeNextTarget()?.slide.render.segments.map((x) => x.text)).toEqual(["line a"])
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line a"])
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line b"])
    })

    it("airs a cut-off line again when it now shares a slide with the next line", () => {
      useSettingsStore.setState({ wordSize: 200 })
      screen(1080, 1080)
      scheduleActions.cueSong(SONG, 0)
      scheduleActions.commitLive()
      expect(words()).toEqual(["line a"])
      // Even that one line runs off the bottom of the screen.
      cut.add(bs().program)

      // 100% on a wide screen: the verse is one slide again. The room saw
      // part of line a and none of line b, so Next airs the whole verse.
      useSettingsStore.setState({ wordSize: 100 })
      screen(1920, 1080)
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line a\nline b"])
    })

    it("goes on from the same line when Word size goes down and back up", () => {
      useSettingsStore.setState({ wordSize: 200 })
      scheduleActions.cueSong(SONG, 2)
      scheduleActions.commitLive()
      useSettingsStore.setState({ wordSize: 100 })
      useSettingsStore.setState({ wordSize: 200 })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["ref b"])

      // At 100% from the refrain's last line, Next goes on to the next verse.
      useSettingsStore.setState({ wordSize: 100 })
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line c"])
    })

    it("follows a font that loads late and splits the hymn", () => {
      scheduleActions.cueSong(SONG, 1)
      scheduleActions.commitLive()
      scheduleActions.cueSong(SONG, 0)
      expect(bs().preview?.segments.map((x) => x.text)).toEqual(["line a\nline b"])

      loadWideFont()
      expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
      // Preview shows the part of the verse that Take would air.
      expect(useScheduleStore.getState().cuedIndex).toBe(0)
      expect(bs().preview?.segments.map((x) => x.text)).toEqual(["line a"])
      // The room has seen the whole refrain, so Next airs the next verse.
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line c"])
    })

    it("keeps On screen's place through Blank and a Word size change", () => {
      scheduleActions.cueSong(SONG, 1)
      scheduleActions.commitLive()
      bs().toggleBlack()
      expect(bs().program).toBeNull()

      useSettingsStore.setState({ wordSize: 200 })
      expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
      bs().toggleBlack()
      expect(words()).toEqual(["ref a\nref b"])
      // The room sees the hymn again, so its row is red.
      const { liveItem, liveSlideIndex } = useScheduleStore.getState()
      expect(programShows(bs(), liveItem, liveSlideIndex)).toBe(true)
      scheduleActions.liveAdvance(1)
      expect(words()).toEqual(["line c"])
    })

    it("shows the stage display and phones the slide Next airs", () => {
      scheduleActions.cueSong(SONG, 1)
      scheduleActions.commitLive()
      useSettingsStore.setState({ wordSize: 200 })
      const next = computeNextTarget()
      expect(next?.slide.render.segments.map((x) => x.text)).toEqual(["line c"])
      scheduleActions.liveAdvance(1)
      expect(bs().program).toEqual(next?.slide.render)
    })

    it("holds back a second Show pressed before Preview moved on, however late it is handled", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      try {
        useScheduleStore.getState().addSong(SONG)
        useScheduleStore.getState().addSong(OTHER)
        const [first, second] = useScheduleStore.getState().items
        scheduleActions.takeItem(first.id)

        // The first Show kept the computer busy, and the second waited its turn.
        vi.setSystemTime(Date.now() + SETTLE_MS + 100)
        vi.stubGlobal("event", { timeStamp: performance.now() - 300 })
        expect(scheduleActions.commitLive()).toBe(false)
        expect(useScheduleStore.getState().liveItem?.id).toBe(first.id)

        vi.unstubAllGlobals()
        expect(scheduleActions.commitLive()).toBe(true)
        expect(useScheduleStore.getState().liveItem?.id).toBe(second.id)
      } finally {
        vi.unstubAllGlobals()
        vi.useRealTimers()
      }
    })

    it("still holds back a quick second Show when the next hymn splits", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      try {
        useScheduleStore.getState().addSong(SONG)
        useScheduleStore.getState().addSong(OTHER)
        const [first, second] = useScheduleStore.getState().items
        scheduleActions.takeItem(first.id)
        expect(useScheduleStore.getState().cuedItem?.id).toBe(second.id)

        // The screen turns square just after, and Preview's verse splits.
        screen(1080, 1080)
        expect(bs().preview?.segments.map((x) => x.text)).toEqual(["other a"])
        expect(scheduleActions.commitLive()).toBe(false)
        expect(useScheduleStore.getState().liveItem?.id).toBe(first.id)

        vi.setSystemTime(Date.now() + SETTLE_MS)
        expect(scheduleActions.commitLive()).toBe(true)
        expect(words()).toEqual(["other a"])
      } finally {
        vi.useRealTimers()
      }
    })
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
      const cued = bs().preview
      scheduleActions.commitLive()
      expect(bs().program?.song?.label).toBe("Verse 2")
      expect(bs().program).toEqual(cued)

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

  it("stops at a song's end, with the next schedule item waiting in Preview", () => {
    useScheduleStore.getState().addSong(SONG)
    useScheduleStore.getState().addScripture([VERSE], "John 3:16")
    const [songItem, verseItem] = useScheduleStore.getState().items
    scheduleActions.takeItem(songItem.id) // song live at stanza 0
    expect(useScheduleStore.getState().cuedItem?.id).toBe(verseItem.id)
    scheduleActions.liveAdvance(1) // refrain
    scheduleActions.liveAdvance(1) // verse 2 (last stanza)
    scheduleActions.liveAdvance(1) // the end: stays put
    expect(useScheduleStore.getState().liveItem?.id).toBe(songItem.id)
    expect(useScheduleStore.getState().liveSlideIndex).toBe(2)
    // The operator has had time to look at Preview.
    vi.setSystemTime(Date.now() + 1000)
    scheduleActions.commitLive()
    vi.useRealTimers()
    expect(useScheduleStore.getState().liveItem?.kind).toBe("scripture")
    expect(useBroadcastStore.getState().program?.reference).toContain("John 3:16")
  })
})

describe("on air", () => {
  const liveOnAir = () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    return programShows(useBroadcastStore.getState(), liveItem, liveSlideIndex)
  }
  const SONG_B: Song = { ...SONG, id: 8, number: 8, title: "Other Hymn" }
  const countdown = () => {
    useBroadcastStore
      .getState()
      .startCountdown({ endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" })
    useBroadcastStore.getState().stopCountdown()
  }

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

  it("names no part of the hymn under a countdown, since Next leaves the countdown up", () => {
    const hymn = useScheduleStore.getState().liveItem
    useBroadcastStore.getState().toggleBlack()
    // Blank holds the hymn, and Next goes on with it once it is back.
    expect(computeNextTarget()).toMatchObject({ item: { id: hymn?.id }, reached: true })
    useBroadcastStore.getState().toggleBlack()

    useBroadcastStore
      .getState()
      .startCountdown({ endsAtEpochMs: Date.now() + 60_000, message: "", onZero: "black" })
    expect(computeNextTarget()?.reached ?? false).toBe(false)
    expect(snapshot().next).toBeNull()
  })

  it("does not bring back a blacked song after another song was taken", () => {
    const songA = useBroadcastStore.getState().program
    useBroadcastStore.getState().toggleBlack()
    scheduleActions.cueSong(SONG_B, 0)
    scheduleActions.commitLive()
    countdown()

    // B after the countdown must not restore song A under song B's red marker.
    useBroadcastStore.getState().toggleBlack()
    const bs = useBroadcastStore.getState()
    expect(bs.program).not.toEqual(songA)
    expect(liveOnAir()).toBe(bs.program !== null)
  })

  it("is not on air when Program shows another item of the same kind", () => {
    // Program holds song A. The live cursor points at song B.
    scheduleActions.cueSong(SONG_B, 1)
    const songB = useScheduleStore.getState().cuedItem
    useScheduleStore.getState().setLive(songB, 1)
    expect(liveOnAir()).toBe(false)
  })

  it("is not on air when Program shows another slide of the live item", () => {
    scheduleActions.selectSlide(1)
    useScheduleStore.setState({ liveSlideIndex: 2 })
    expect(liveOnAir()).toBe(false)
  })

  // A countdown replaces what Black held, so the song does not come back
  // under the live marker. The cursor stays where it was.
  it("keeps the cursor but brings nothing back after Black and a countdown", () => {
    useBroadcastStore.getState().toggleBlack()
    countdown()
    useBroadcastStore.getState().toggleBlack()
    expect(useScheduleStore.getState().liveSlideIndex).toBe(1)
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

  it("keeps each chosen stanza beside its own translation when only some are used", () => {
    const [verse2, refrain] = [2, 1]
    scheduleActions.cueSong(SONG, 0, {
      displayMode: "both",
      sibling: SIBLING,
      only: [refrain, verse2],
    })
    const cued = useScheduleStore.getState().cuedItem as SongScheduleItem
    expect(cued.sections).toEqual([SONG.sections[refrain], SONG.sections[verse2]])
    expect(cued.pairedSections?.map((s) => s?.text ?? null)).toEqual(["twi ref", null])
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

  it("keeps the translation's abbreviation with a passage, for after its Bible is removed", () => {
    const bsb = {
      id: 1001,
      abbreviation: "BSB",
      title: "Berean Standard",
      language: "en",
      is_copyrighted: false,
      is_downloaded: true,
      built_in: false,
    }
    useBibleStore.setState({ translations: [bsb], activeTranslationId: 1001 })
    useScheduleStore.getState().addScripture([{ ...v(16), translation_id: 1001 }], "John 3:16")
    expect((useScheduleStore.getState().items[0] as ScriptureScheduleItem).translation).toBe("BSB")
    useBibleStore.setState({ translations: [] })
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

  it("gives a chapter's row the verse heard next, and says when there is no such row", () => {
    const schedule = () => useScheduleStore.getState()
    schedule().addScripture([v(1)], "John 3", { isChapterOnly: true })
    expect(schedule().updateEarlyRef([{ ...v(1), book_number: 41 }], "Mark 3:1")).toBe(false)
    expect(schedule().updateEarlyRef([v(16)], "John 3:16")).toBe(true)
    expect(schedule().items).toMatchObject([{ reference: "John 3:16", verses: [{ verse: 16 }] }])
    // The row names its verse now, so the next one heard doesn't take its place.
    expect(schedule().updateEarlyRef([v(17)], "John 3:17")).toBe(false)
    expect(schedule().items).toHaveLength(1)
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

  it("adds at an index without selecting it or touching Preview", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "One", [slide("s1", "one")]))
    useScheduleStore.getState().setActiveItem(null)
    useScheduleStore.getState().addPresentation(deck("d2", "Two", [slide("s2", "two")]), { at: 0 })
    const { items, activeItemId, cuedItem } = useScheduleStore.getState()
    expect(items.map((i) => i.kind === "presentation" && i.presentationId)).toEqual(["d2", "d1"])
    expect(activeItemId).toBeNull()
    expect(cuedItem).toBeNull()
  })

  it("returns false and leaves items untouched when no item carries that id", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))
    const itemsBefore = useScheduleStore.getState().items

    const ok = useScheduleStore.getState().updatePresentationItem("missing", [], "x")
    expect(ok).toBe(false)
    expect(useScheduleStore.getState().items).toBe(itemsBefore)
  })

  it("refreshes a cued copy of the deck and leaves the live one as it aired", () => {
    useScheduleStore.getState().addPresentation(deck("d1", "Old", [slide("s1", "old")]))
    const item = useScheduleStore.getState().items[0]
    useScheduleStore.getState().setLive(item, 0)
    useScheduleStore.getState().setCued(item, 0)

    useScheduleStore.getState().updatePresentationItem("d1", [slide("s2", "new")], "New Title")

    const s = useScheduleStore.getState()
    expect(s.liveItem).toBe(item)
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

    it("says a schedule row with every slide hidden cued nothing, so a phone can say so", () => {
      const only = { ...slide("s1", "secret"), hidden: true }
      useScheduleStore.getState().addPresentation(deck("d1", "Notices", [only]))
      const row = useScheduleStore.getState().items[0].id
      expect(scheduleActions.selectItem(row)).toBe(false)
      expect(scheduleActions.commitLive()).toBe(false)
      expect(scheduleActions.selectItem("no-such-row")).toBe(false)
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

    it("brings a slide back from Blank with the builds the room had already seen", () => {
      const click = { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" } as const
      const base = slide("s1", "one")
      const built: Slide = { ...base, elements: [{ ...base.elements[0], animation: click }] }
      scheduleActions.cuePresentation(deck("d1", "Deck", [built, slide("s2", "two")]), 0)
      scheduleActions.commitLive()
      scheduleActions.nextSlide()
      const live = () => useBroadcastStore.getState()
      expect(live().programBuildStep).toBe(1)
      live().toggleBlack()
      expect(live().programSlide).toBeNull()
      live().toggleBlack()
      expect(live().programSlide?.elements[0].id).toBe("s1-t")
      expect(live().programBuildStep).toBe(1)
    })

    it("sends the room each build as Next brings it in and Back takes it out", () => {
      const click = { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" } as const
      const base = slide("s1", "one")
      const built: Slide = { ...base, elements: [{ ...base.elements[0], animation: click }] }
      scheduleActions.cuePresentation(deck("d1", "Deck", [built, slide("s2", "two")]), 0)
      scheduleActions.commitLive()
      invokeMock.mockClear()
      scheduleActions.nextSlide()
      scheduleActions.prevSlide()
      const sent = invokeMock.mock.calls
        .filter(([cmd]) => cmd === "set_live_output")
        .map(([, arg]) => (arg as { payload: { buildStep: number } }).payload.buildStep)
      expect(sent).toEqual([1, 0])
      expect(aired().map((s) => s?.elements[0].id)).toEqual(["s1-t", "s1-t"])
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

    describe("with every slide hidden since", () => {
      const NOTHING = { tone: "warn", title: "Nothing to show from Notices" }
      const d = deck("d1", "Notices", [slide("s1", "one"), slide("s2", "two")])
      const hideAll = () =>
        usePresentationStore
          .getState()
          .upsert({ ...d, slides: d.slides.map((s) => ({ ...s, hidden: true })) })

      beforeEach(() => {
        island.reset()
        usePresentationStore.getState().upsert(d)
      })
      afterEach(() => island.reset())

      it.each([
        ["Home", scheduleActions.firstSlide],
        ["End", scheduleActions.lastSlide],
        ["a click on a slide", () => scheduleActions.selectSlide(1)],
      ])("%s keeps the room's slide up and says why nothing else shows", (_, press) => {
        scheduleActions.cuePresentation(d, 0)
        scheduleActions.commitLive()
        hideAll()
        press()
        expect(shown()).toEqual(["s1-t"])
        expect(island.get().notice).toMatchObject(NOTHING)
      })

      it("Show leaves the room as it was and says why", () => {
        scheduleActions.showVerse(VERSE, "John 3:16")
        scheduleActions.cuePresentation(d, 0)
        hideAll()
        expect(scheduleActions.commitLive()).toBe(false)
        expect(useBroadcastStore.getState().program?.reference).toContain("John 3:16")
        expect(shown()).toBeNull()
        expect(island.get().notice).toMatchObject(NOTHING)
      })
    })

    it("falls back to the scheduled copy when the deck is gone", () => {
      const d = deck("d1", "Notices", [slide("s1", "one")])
      useScheduleStore.getState().addPresentation(d)
      scheduleActions.takeItem(itemFor("d1"))
      expect(shown()).toEqual(["s1-t"])
    })

    it("airs the deck as last saved once the deck leaves the library", () => {
      const stop = startDeckFollow()
      try {
        const d = deck("d1", "Notices", [slide("s1", "one"), slide("s2", "two")])
        usePresentationStore.getState().upsert(d)
        useScheduleStore.getState().addPresentation(d)

        // Hide the first slide and retitle the deck in the Studio, then
        // delete the deck from the library.
        usePresentationStore.getState().openEditor("d1")
        usePresentationStore.setState({
          draft: {
            ...d,
            title: "Notices 2",
            slides: [{ ...d.slides[0], hidden: true }, d.slides[1]],
          },
        })
        usePresentationStore.getState().saveEditor()
        usePresentationStore.getState().closeEditor()
        usePresentationStore.getState().removeItem("d1")

        scheduleActions.takeItem(itemFor("d1"))
        expect(shown()).toEqual(["s2-t"])
        expect(useScheduleStore.getState().liveItem).toMatchObject({
          title: "Notices 2",
          slides: [{ id: "s2" }],
        })
      } finally {
        stop()
      }
    })

    it("steps over a deck with every slide hidden", () => {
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
      // Preview moves on past the empty deck.
      expect(useScheduleStore.getState().cuedItem?.id).toBe(itemFor("b"))
      // A video's end that moves on goes the same way.
      scheduleActions.liveNextItem()
      expect(shown()).toEqual(["b1-t"])
      expect(useScheduleStore.getState().liveItem?.id).toBe(itemFor("b"))
    })
  })

  describe("the key Program keeps when a Studio save changes the live deck", () => {
    const bs = () => useBroadcastStore.getState()
    const live = () => useScheduleStore.getState()
    const D = deck("d1", "Notices", [slide("s1", "one"), slide("s2", "two"), slide("s3", "three")])
    let stop: () => void

    /** The deck taken live on s2, as the Studio's library holds it. */
    function takeS2() {
      usePresentationStore.getState().upsert(D)
      useScheduleStore.getState().addPresentation(D)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      scheduleActions.selectSlide(1)
      expect(bs().programSlide?.id).toBe("s2")
    }
    /** A save that renames the deck: the live slide stays, the key changes. */
    const rename = () => usePresentationStore.getState().upsert({ ...D, title: "Renamed" })
    const hideS2 = () =>
      usePresentationStore.getState().upsert({
        ...D,
        slides: [D.slides[0], { ...D.slides[1], hidden: true }, D.slides[2]],
      })

    beforeEach(() => {
      bs().clearProgram()
      usePresentationStore.setState({ items: [] })
      stop = startDeckFollow()
    })
    afterEach(() => stop())

    it("moves the key and keeps the row on air when the live slide stays", () => {
      takeS2()
      const before = bs().programSource
      rename()
      expect(bs().programSource).not.toBe(before)
      expect(bs().programSource).toBe(programSourceKey(live().liveItem!, 1))
      expect(programShows(bs(), live().liveItem, live().liveSlideIndex)).toBe(true)
    })

    it("moves Black's held key too, so the row is red again once Black ends", () => {
      takeS2()
      bs().toggleBlack()
      expect(bs().programSource).toBeNull()
      rename()
      expect(bs().preBlackSource).toBe(programSourceKey(live().liveItem!, 1))
      bs().toggleBlack()
      expect(bs().programSource).toBe(programSourceKey(live().liveItem!, 1))
      expect(programShows(bs(), live().liveItem, live().liveSlideIndex)).toBe(true)
    })

    it("leaves Black's held key alone when the save hides the held slide", () => {
      takeS2()
      const held = bs().preBlackSource
      bs().toggleBlack()
      expect(bs().preBlackSource).not.toBe(held)
      expect(bs().preBlackSource).toBe(programSourceKey(live().liveItem!, 1))
      hideS2()
      expect(live().liveGap).not.toBeNull()
      // The cursor sits on s1 now. A key that moved to it would name s1 while
      // Program shows the hidden s2 once Black ends.
      bs().toggleBlack()
      expect(bs().programSlide?.id).toBe("s2")
      expect(bs().programSource).not.toBe(programSourceKey(live().liveItem!, live().liveSlideIndex))
      expect(programShows(bs(), live().liveItem, live().liveSlideIndex)).toBe(false)
      // The hidden slide still counts as on air, by its id.
      expect(programShows(bs(), live().liveItem, live().liveSlideIndex, "s2")).toBe(true)
    })

    it("does not move the key while the on-air slide is hidden", () => {
      takeS2()
      // Program lags the cursor: it holds s1 under the key of slide 2. The
      // slide at the cursor after the save (s1) is then the one on air.
      const item = live().liveItem!
      const s1 = slidesForItem(item)[0]
      bs().setProgram(s1.render, null, s1.slide ?? null, null, programSourceKey(item, 1))
      const key = bs().programSource
      hideS2()
      expect(live().liveGap).not.toBeNull()
      expect(bs().programSource).toBe(key)
    })

    it("does not move the key when Program is not showing the live slide", () => {
      takeS2()
      const item = live().liveItem!
      const s3 = slidesForItem(item)[2]
      bs().setProgram(s3.render, null, s3.slide ?? null, null, programSourceKey(item, 1))
      const key = bs().programSource
      rename()
      expect(bs().programSource).toBe(key)
    })

    it("does not move the key when the deck comes back without the on-air slide", () => {
      takeS2()
      const onAir = bs().programSlide
      usePresentationStore.getState().removeItem("d1")
      // The same deck returns to the library with other slides. The row's
      // copy still airs s2, and nothing at the cursor is on air.
      usePresentationStore
        .getState()
        .upsert({ ...D, slides: [slide("x1", "new one"), slide("x2", "new two")] })
      expect(bs().programSlide).toBe(onAir)
      expect(programShows(bs(), live().liveItem, live().liveSlideIndex)).toBe(false)
    })

    it("reads the gap's slide as on air only for this row and this slide", () => {
      takeS2()
      const item = live().liveItem!
      const key = bs().programSource!
      const base = { programCountdown: null, programSource: key, programSlide: { id: "s2" } }
      // A gap open on s2, with s2 on air from this row.
      expect(programShows(base as never, item, 0, "s2")).toBe(true)
      // Program is on another slide of this row: the gap's slide is not on air.
      expect(programShows({ ...base, programSlide: { id: "s3" } } as never, item, 0, "s2")).toBe(
        false,
      )
      // Program holds the gap's slide id from another row of the same deck.
      expect(programShows({ ...base, programSource: "row-b|rev|1" } as never, item, 0, "s2")).toBe(
        false,
      )
      // No gap open: only the exact key counts.
      expect(programShows(base as never, item, 0)).toBe(false)
    })

    it("does not move the key of another row of the same deck", () => {
      takeS2()
      const rowA = live().liveItem!
      const rowB = { ...rowA, id: "row-b" }
      useScheduleStore.setState({ items: [rowA, rowB] })
      scheduleActions.takeItem(rowB.id)
      scheduleActions.selectSlide(1)
      expect(bs().programSource?.startsWith("row-b|")).toBe(true)
      // Row A is the live item while Program shows row B's copy of s2.
      useScheduleStore.getState().setLive(rowA, 1)
      const key = bs().programSource
      rename()
      expect(live().liveItem?.id).toBe(rowA.id)
      expect(bs().programSource).toBe(key)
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
