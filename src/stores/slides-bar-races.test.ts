import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, MediaItem, Verse } from "@/types"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))
// Frames a test says run off the bottom of the screen.
const { cut } = vi.hoisted(() => ({ cut: new Set<unknown>() }))
vi.mock("@/lib/measure-canvas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/measure-canvas")>()),
  frameRunsOver: (_theme: unknown, frame: unknown) => cut.has(frame),
}))

import { showHeardVerse } from "@/engine/heard-today"
import { SETTLE_MS } from "@/engine/island"
import { notify } from "@/engine/notify"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { fetchChapter, forgetChapters } from "@/lib/chapters"
import { slidesForItem } from "@/lib/schedule-slides"
import { oneLineScriptureTheme as packed } from "@/test/scripture-theme"
import { useBroadcastStore } from "./broadcast-store"
import { scheduleActions, startPassageFollow, useScheduleStore } from "./schedule-store"
import { useSettingsStore } from "./settings-store"
import { useOutputStore } from "./output-store"

const verse = (n: number, text = `Verse ${n} of the chapter, with a few words in it.`): Verse => ({
  id: n,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: n,
  text,
})
const CHAPTER = [1, 2, 3, 4, 5].map((n) => verse(n))

const sized = (id: string, scale: number) => ({
  ...BUILTIN_THEMES[0],
  id,
  builtin: false,
  verseText: {
    ...BUILTIN_THEMES[0].verseText,
    fontSize: BUILTIN_THEMES[0].verseText.fontSize * scale,
  },
})
// Small type fits three verses on one page. Big type needs a page per verse.
const SMALL = sized("small-type", 0.5)
const BIG = sized("big-type", 2.5)

const VIDEO: MediaItem = {
  id: "clip",
  kind: "video",
  src: "clip.mp4",
  path: "/media/clip.mp4",
  name: "clip",
  fit: "contain",
  loop: false,
  mute: false,
}

const programWords = () => useBroadcastStore.getState().program?.segments.map((s) => s.text)
const previewWords = () => useBroadcastStore.getState().preview?.segments.map((s) => s.text)
const flush = () => new Promise((r) => setTimeout(r, 0))

/** A heard John 3:16, whose full words get_verse loads. */
const HEARD: DetectionResult = {
  verse_ref: "John 3:16",
  verse_text: "For God so loved",
  book_name: "John",
  book_number: 43,
  chapter: 3,
  verse: 16,
  confidence: 0.9,
  source: "direct",
  auto_queued: false,
  transcript_snippet: "",
  is_chapter_only: false,
  translation_id: 1,
}
const HEARD_VERSE = verse(16, "For God so loved the world, that he gave his only begotten Son.")

/** get_chapter and get_verse calls that answer only when the test says so. */
function deferBoth() {
  let chapter!: (verses: Verse[]) => void
  let heard!: (v: Verse) => void
  invokeMock.mockImplementation((cmd: string) =>
    cmd === "get_chapter"
      ? new Promise<Verse[]>((resolve) => (chapter = resolve))
      : cmd === "get_verse"
        ? new Promise<Verse>((resolve) => (heard = resolve))
        : Promise.resolve(undefined),
  )
  return { chapter: (v: Verse[]) => chapter(v), heard: (v: Verse) => heard(v) }
}

/** A get_chapter call that answers only when the test says so. */
function deferChapter() {
  let answer!: (verses: Verse[]) => void
  invokeMock.mockImplementation((cmd: string) =>
    cmd === "get_chapter"
      ? new Promise<Verse[]>((resolve) => (answer = resolve))
      : Promise.resolve(undefined),
  )
  return (verses: Verse[]) => answer(verses)
}

beforeEach(() => {
  cut.clear()
  invokeMock.mockReset()
  invokeMock.mockResolvedValue(undefined)
  forgetChapters()
  // These pages were measured with words shrinking before they split.
  useSettingsStore.setState({ keepWordsLarge: false })
  useScheduleStore.setState({
    items: [],
    activeItemId: null,
    cuedItem: null,
    cuedIndex: 0,
    liveItem: null,
    liveSlideIndex: 0,
  })
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.setState({
    preview: null,
    previewMedia: null,
    previewSlide: null,
    themes: [...BUILTIN_THEMES, SMALL, BIG],
    scriptureThemeId: SMALL.id,
  })
})

describe("a step that waits for its chapter", () => {
  it("plays queued steps through the pages of a long verse before the next verse", async () => {
    const answer = deferChapter()
    const theme = packed("narrow", 18)
    const long = verse(2, "alpha beta gamma delta epsilon zeta eta theta")
    const chapter = [verse(1, "Start"), long, verse(3, "Finish")]
    useBroadcastStore.setState({ themes: [theme], scriptureThemeId: theme.id })
    scheduleActions.cueVerse(chapter[0], "John 3:1")
    scheduleActions.commitLive()
    scheduleActions.liveAdvance(1)
    scheduleActions.liveAdvance(1)
    const loaded = fetchChapter(1, 43, 3)
    answer(chapter)
    await loaded
    expect(programWords()).toEqual(["epsilon zeta eta theta"])
    scheduleActions.liveAdvance(1)
    expect(programWords()).toEqual(["Finish"])
    scheduleActions.liveAdvance(-1)
    expect(programWords()).toEqual(["epsilon zeta eta theta"])
  })

  it("treats an invalid chapter reply as a failed load and lets the operator retry", async () => {
    const said = vi.spyOn(notify, "warn")
    const before = verse(1, "Start")
    scheduleActions.showVerse(before, "John 3:1")
    scheduleActions.liveAdvance(1)
    await expect(fetchChapter(1, 43, 3)).rejects.toThrow()
    expect(programWords()).toEqual(["Start"])
    expect(said).toHaveBeenCalledWith("Couldn't load John 3", expect.anything())

    invokeMock.mockResolvedValue([before, verse(2, "After")])
    scheduleActions.liveAdvance(1)
    await fetchChapter(1, 43, 3)
    expect(programWords()).toEqual(["After"])
  })

  it("does not undo Black when the chapter lands after it", async () => {
    const answer = deferChapter()
    scheduleActions.showVerse(verse(3), "John 3:3")
    const live = useScheduleStore.getState().liveItem
    scheduleActions.liveAdvance(1)
    useBroadcastStore.getState().toggleBlack()
    answer(CHAPTER)
    await flush()
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useBroadcastStore.getState().preBlackProgram?.segments[0].text).toBe(verse(3).text)
    expect(useScheduleStore.getState().liveItem).toBe(live)
  })

  it("does not undo a newer Take", async () => {
    const answer = deferChapter()
    scheduleActions.showVerse(verse(3), "John 3:3")
    scheduleActions.liveAdvance(1)
    scheduleActions.cueVerse(verse(1), "John 3:1")
    scheduleActions.commitLive()
    answer(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(1).text])
  })

  it("comes to no step when Down then Up are pressed before the chapter is in", async () => {
    const answer = deferChapter()
    scheduleActions.showVerse(verse(3), "John 3:3")
    const live = useScheduleStore.getState().liveItem
    scheduleActions.liveAdvance(1)
    scheduleActions.liveAdvance(-1)
    answer(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
    expect(useScheduleStore.getState().liveItem).toBe(live)
  })

  it("lets a Heard show asked for after the step win, though the chapter comes back first", async () => {
    const answer = deferBoth()
    scheduleActions.showVerse(verse(3), "John 3:3")
    scheduleActions.liveAdvance(1)
    void showHeardVerse(HEARD)
    answer.chapter(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
    answer.heard(HEARD_VERSE)
    await flush()
    expect(programWords()).toEqual([HEARD_VERSE.text])
  })

  it("lets a step asked for after a Heard show win, though the verse comes back first", async () => {
    const answer = deferBoth()
    scheduleActions.showVerse(verse(3), "John 3:3")
    void showHeardVerse(HEARD)
    scheduleActions.liveAdvance(1)
    answer.heard(HEARD_VERSE)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
    answer.chapter(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(4).text])
  })

  it("keeps the steps pressed before and after a Heard show when the last one is newest", async () => {
    const answer = deferBoth()
    scheduleActions.showVerse(verse(1), "John 3:1")
    scheduleActions.liveAdvance(1)
    void showHeardVerse(HEARD)
    scheduleActions.liveAdvance(1)
    answer.chapter(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
    answer.heard(HEARD_VERSE)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
  })

  it("lets a Heard show still loading air when a later step goes nowhere", async () => {
    let heard!: (v: Verse) => void
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_chapter"
        ? Promise.resolve(CHAPTER)
        : cmd === "get_verse"
          ? new Promise<Verse>((resolve) => (heard = resolve))
          : Promise.resolve(undefined),
    )
    await fetchChapter(1, 43, 3)
    scheduleActions.showVerse(verse(5), "John 3:5")
    void showHeardVerse(HEARD)
    // The last verse of the chapter is up, so Down stays put.
    scheduleActions.liveAdvance(1)
    expect(programWords()).toEqual([verse(5).text])
    heard(HEARD_VERSE)
    await flush()
    expect(programWords()).toEqual([HEARD_VERSE.text])
  })

  it("keeps a step pressed after Black and back, though an older one waits too", async () => {
    const answer = deferChapter()
    scheduleActions.showVerse(verse(3), "John 3:3")
    scheduleActions.liveAdvance(1)
    useBroadcastStore.getState().toggleBlack()
    useBroadcastStore.getState().toggleBlack()
    scheduleActions.liveAdvance(1)
    answer(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(4).text])
  })

  it("says so when the chapter cannot be loaded", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_chapter" ? Promise.reject(new Error("no db")) : Promise.resolve(undefined),
    )
    const said = vi.spyOn(notify, "warn")
    scheduleActions.showVerse(verse(3), "John 3:3")
    scheduleActions.liveAdvance(1)
    await flush()
    expect(programWords()).toEqual([verse(3).text])
    expect(said).toHaveBeenCalledWith("Couldn't load John 3", expect.anything())
  })

  it("steps once the chapter is in when nothing else moved", async () => {
    const answer = deferChapter()
    scheduleActions.showVerse(verse(3), "John 3:3")
    scheduleActions.liveAdvance(1)
    answer(CHAPTER)
    await flush()
    expect(programWords()).toEqual([verse(4).text])
  })
})

describe("stepping while nothing of the live item is on screen", () => {
  it("names the operator's own Blank key when a step is blocked", () => {
    const said = vi.spyOn(notify, "info")
    const { hotkeys } = useSettingsStore.getState()
    try {
      useSettingsStore.setState({ hotkeys: { blank: "KeyH" } })
      scheduleActions.showVerse(verse(1), "John 3:1")
      useBroadcastStore.getState().toggleBlack()
      scheduleActions.liveAdvance(1)
      expect(said).toHaveBeenCalledWith(
        "The screen is blank",
        expect.objectContaining({
          detail: "Press H to bring it back, then step.",
        }),
      )
    } finally {
      useSettingsStore.setState({ hotkeys })
    }
  })

  function passageOnAir() {
    useBroadcastStore.setState({ scriptureThemeId: BIG.id })
    scheduleActions.cuePassage([verse(1), verse(2), verse(3)], "John 3:1-3")
    scheduleActions.commitLive()
  }
  const steps = () => [
    () => scheduleActions.liveAdvance(1),
    () => scheduleActions.liveAdvance(-1),
    () => scheduleActions.selectSlide(2),
    () => scheduleActions.firstSlide(),
    () => scheduleActions.lastSlide(),
    () => scheduleActions.liveNextItem(),
  ]

  it("keeps the screen dark after Black, and says how to bring it back", () => {
    passageOnAir()
    useBroadcastStore.getState().toggleBlack()
    const said = vi.spyOn(notify, "info")
    for (const step of steps()) step()
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(said).toHaveBeenCalledWith("The screen is blank", expect.anything())
  })

  it("keeps the screen clear after Clear, and says so", () => {
    passageOnAir()
    useBroadcastStore.getState().clearProgram()
    const said = vi.spyOn(notify, "info")
    for (const step of steps()) step()
    expect(useBroadcastStore.getState().program).toBeNull()
    expect(said).toHaveBeenCalledWith("Nothing from the last item is on screen", expect.anything())
  })
})

describe("a passage the theme split differently since it went up", () => {
  it.each([
    { delta: 1, from: 69, to: 62, at: 0, old: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], next: [10, 11, 12] },
    {
      delta: -1,
      from: 62,
      to: 69,
      at: 1,
      old: [10, 11, 12],
      next: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    },
  ])("reaches an overlapping page when stepping $delta", ({ delta, from, to, at, old, next }) => {
    const first = packed("before", from)
    const second = packed("after", to)
    const passage = Array.from({ length: 12 }, (_, index) =>
      verse(index + 1, `word${String(index + 1).padStart(2, "0")}`),
    )
    const numbers = () =>
      useBroadcastStore.getState().program?.segments.map((segment) => segment.verseNumber)
    useBroadcastStore.setState({ themes: [first, second], scriptureThemeId: first.id })
    scheduleActions.cuePassage(passage, "John 3:1-12")
    scheduleActions.previewSlide(at)
    scheduleActions.commitLive()
    expect(numbers()).toEqual(old)

    useBroadcastStore.setState({ scriptureThemeId: second.id })
    scheduleActions.liveAdvance(delta)
    expect(numbers()).toEqual(next)
  })

  it("continues from the words already read on an unnumbered page after reflow", () => {
    const tight = packed("tight", 18)
    const looser = packed("looser", 24)
    const passage = [
      verse(1, "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda"),
      verse(2, "After"),
    ]
    useBroadcastStore.setState({ themes: [tight, looser], scriptureThemeId: tight.id })
    scheduleActions.cuePassage(passage, "John 3:1-2")
    scheduleActions.previewSlide(1)
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().program?.segments).toEqual([
      { text: "epsilon zeta eta theta", verseNumber: undefined },
    ])
    useBroadcastStore.setState({ scriptureThemeId: looser.id })
    scheduleActions.liveAdvance(1)
    expect(programWords()).toEqual(["zeta eta theta iota kappa lambda"])
    scheduleActions.liveAdvance(1)
    expect(programWords()).toEqual(["After"])
  })

  it("steps on from the words on screen, not the old page number", () => {
    const passage = [1, 2, 3, 4, 5].map((n) => verse(n, `Verse ${n}.`))
    scheduleActions.cuePassage(passage, "John 3:1-5")
    scheduleActions.commitLive()
    expect(programWords()).toHaveLength(5)

    useBroadcastStore.setState({ scriptureThemeId: BIG.id })
    scheduleActions.liveAdvance(1)
    // Every verse was on screen, so there is nothing after it to show.
    expect(programWords()).toHaveLength(5)

    scheduleActions.liveAdvance(-1)
    expect(programWords()).toHaveLength(5)
  })

  it("airs a verse cut off at the bottom again from its first page, not the next verse", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    const long = verse(2, Array.from({ length: 24 }, (_, i) => `word${i}`).join(" "))
    scheduleActions.cueVerse(long, "John 3:2")
    scheduleActions.commitLive()
    const live = useScheduleStore.getState().liveItem!
    expect(slidesForItem(live, SMALL)).toHaveLength(1)
    // A theme with bigger words: the verse runs off the bottom of the screen
    // until it is split into pages, so the room saw only its top.
    cut.add(useBroadcastStore.getState().program)
    useBroadcastStore.setState({ scriptureThemeId: BIG.id })
    const pages = slidesForItem(live, BIG)
    expect(pages.length).toBeGreaterThan(1)

    scheduleActions.liveAdvance(1)
    await flush()
    expect(useBroadcastStore.getState().program).toEqual(pages[0].render)
    scheduleActions.liveAdvance(1)
    await flush()
    expect(useBroadcastStore.getState().program).toEqual(pages[1].render)
  })

  it("airs the first verse after the page on screen when Next is pressed", () => {
    const passage = [1, 2, 3, 4, 5, 6, 7].map((n) => verse(n, `Verse ${n}.`))
    scheduleActions.cuePassage(passage.slice(0, 6), "John 3:1-6")
    scheduleActions.commitLive()
    expect(programWords()).toHaveLength(6)
    // The live item grows to verse 7 and the theme now fits one verse a page.
    const live = useScheduleStore.getState().liveItem!
    useScheduleStore.setState({ liveItem: { ...live, verses: passage } as typeof live })
    useBroadcastStore.setState({ scriptureThemeId: BIG.id })
    scheduleActions.liveAdvance(1)
    expect(programWords()).toEqual(["Verse 7."])
  })
})

describe("Take airs what Preview shows", () => {
  it("keeps a video's trim and end setting made in Preview", () => {
    scheduleActions.cueMedia(VIDEO)
    useBroadcastStore.getState().setPreviewMedia({ inPoint: 2, outPoint: 9, onEnd: "black" })
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().programMedia).toMatchObject({
      id: "clip",
      inPoint: 2,
      outPoint: 9,
      onEnd: "black",
    })
  })

  it("follows a theme change in Preview to the page holding the same first verse", () => {
    const stop = startPassageFollow()
    try {
      const passage = [verse(1), verse(2), verse(3)]
      scheduleActions.cuePassage(passage, "John 3:1-3")
      const cued = useScheduleStore.getState().cuedItem!
      expect(slidesForItem(cued, SMALL)).toHaveLength(1)
      expect(slidesForItem(cued, BIG).length).toBeGreaterThan(1)

      useBroadcastStore.getState().setDefaultTheme("scripture", BIG.id)
      expect(useScheduleStore.getState().cuedIndex).toBe(0)
      expect(previewWords()).toEqual([verse(1).text])

      scheduleActions.commitLive()
      expect(programWords()).toEqual([verse(1).text])
    } finally {
      stop()
    }
  })

  it("airs the page Preview shows when the theme changed while it was cued on a later page", () => {
    const stop = startPassageFollow()
    try {
      useBroadcastStore.setState({ scriptureThemeId: BIG.id })
      scheduleActions.cuePassage([verse(1), verse(2), verse(3)], "John 3:1-3")
      scheduleActions.previewSlide(2)
      expect(previewWords()).toEqual([verse(3).text])

      useBroadcastStore.getState().setDefaultTheme("scripture", SMALL.id)
      expect(useScheduleStore.getState().cuedIndex).toBe(0)
      const shown = previewWords()
      expect(shown).toContain(verse(3).text)

      scheduleActions.commitLive()
      expect(programWords()).toEqual(shown)
    } finally {
      stop()
    }
  })
})

describe("a new main screen shape", () => {
  afterEach(() => useOutputStore.setState({ monitor: null }))
  const WORDS = "In the beginning was the Word, and the Word was with God, and the Word was God."
  const shape = (width: number, height: number) =>
    useOutputStore.setState({
      monitor: { name: "Projector", position: { x: 0, y: 0 }, size: { width, height } },
    })

  it("keeps Preview on the same words, and Take airs them", () => {
    const stop = startPassageFollow()
    try {
      shape(1920, 1080)
      useBroadcastStore.setState({ scriptureThemeId: BUILTIN_THEMES[0].id })
      const passage = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => verse(n, WORDS))
      scheduleActions.cuePassage(passage, "John 1:1-8")
      const cued = useScheduleStore.getState().cuedItem!
      const wide = slidesForItem(cued, BUILTIN_THEMES[0], undefined, {
        screen: { width: 1920, height: 1080 },
        large: true,
      })
      expect(wide.length).toBeGreaterThan(1)
      scheduleActions.previewSlide(1)
      const first = useBroadcastStore.getState().preview!.segments[0].verseNumber

      shape(1080, 1080)
      const square = slidesForItem(cued, BUILTIN_THEMES[0], undefined, {
        screen: { width: 1080, height: 1080 },
        large: true,
      })
      expect(square.length).toBeGreaterThan(wide.length)
      const { cuedIndex } = useScheduleStore.getState()
      expect(square[cuedIndex].render.segments.map((g) => g.verseNumber)).toContain(first)
      expect(previewWords()).toEqual(square[cuedIndex].render.segments.map((g) => g.text))

      scheduleActions.commitLive()
      expect(programWords()).toEqual(square[cuedIndex].render.segments.map((g) => g.text))
    } finally {
      stop()
    }
  })

  it("keeps Preview on the same words when Keep words large is turned on, and leaves On screen", () => {
    const stop = startPassageFollow()
    try {
      shape(1080, 1080)
      useSettingsStore.setState({ keepWordsLarge: false })
      useBroadcastStore.setState({ scriptureThemeId: BUILTIN_THEMES[0].id })
      // Two sentences a verse fit a square slide at three quarters size, not at full size.
      const passage = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => verse(n, `${WORDS} ${WORDS}`))
      scheduleActions.cuePassage(passage, "John 1:1-8")
      const cued = useScheduleStore.getState().cuedItem!
      const fit = (large: boolean) => ({ screen: { width: 1080, height: 1080 }, large })
      const small = slidesForItem(cued, BUILTIN_THEMES[0], undefined, fit(false))
      scheduleActions.commitLive()
      const onAir = programWords()
      // Take moved Preview on, so cue the passage again at its last page.
      scheduleActions.cuePassage(passage, "John 1:1-8")
      scheduleActions.previewSlide(small.length - 1)
      const last = useBroadcastStore.getState().preview!.segments.at(-1)!.verseNumber

      useSettingsStore.setState({ keepWordsLarge: true })
      const large = slidesForItem(cued, BUILTIN_THEMES[0], undefined, fit(true))
      expect(large.length).toBeGreaterThan(small.length)
      const { cuedIndex } = useScheduleStore.getState()
      const shown = large[cuedIndex].render.segments
      expect(shown.map((g) => g.verseNumber)).toContain(last)
      expect(previewWords()).toEqual(shown.map((g) => g.text))
      expect(programWords()).toEqual(onAir)
    } finally {
      useSettingsStore.setState({ keepWordsLarge: true })
      stop()
    }
  })

  it("keeps Preview on the same words when Word size goes up, and leaves On screen", () => {
    const stop = startPassageFollow()
    try {
      shape(1080, 1080)
      useSettingsStore.setState({ keepWordsLarge: true, wordSize: 100 })
      useBroadcastStore.setState({ scriptureThemeId: BUILTIN_THEMES[0].id })
      const passage = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => verse(n, WORDS))
      scheduleActions.cuePassage(passage, "John 1:1-8")
      const cued = useScheduleStore.getState().cuedItem!
      const fit = (size: number) => ({ screen: { width: 1080, height: 1080 }, large: true, size })
      const normal = slidesForItem(cued, BUILTIN_THEMES[0], undefined, fit(1))
      scheduleActions.commitLive()
      const onAir = useBroadcastStore.getState().program!
      scheduleActions.cuePassage(passage, "John 1:1-8")
      scheduleActions.previewSlide(normal.length - 1)
      const last = useBroadcastStore.getState().preview!.segments.at(-1)!.verseNumber

      useSettingsStore.getState().setWordSize(150)
      const big = slidesForItem(cued, BUILTIN_THEMES[0], undefined, fit(1.5))
      expect(big.length).toBeGreaterThan(normal.length)
      const { cuedIndex } = useScheduleStore.getState()
      const shown = big[cuedIndex].render.segments
      expect(shown.map((g) => g.verseNumber)).toContain(last)
      expect(previewWords()).toEqual(shown.map((g) => g.text))
      expect(useBroadcastStore.getState().preview!.textScale).toBe(1.5)
      // On screen keeps the slide the room sees, at the size it went up at.
      expect(useBroadcastStore.getState().program).toBe(onAir)
      expect(onAir.textScale).toBeUndefined()
    } finally {
      useSettingsStore.setState({ wordSize: 100 })
      stop()
    }
  })
})

describe("removing what Preview holds", () => {
  function scheduleTwo() {
    const store = useScheduleStore.getState()
    store.addSong({
      id: 1,
      number: 1,
      title: "First",
      collection: "Hymnal",
      hymnalSlug: "h",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "one" }],
    })
    store.addSong({
      id: 2,
      number: 2,
      title: "Second",
      collection: "Hymnal",
      hymnalSlug: "h",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "two" }],
    })
    return useScheduleStore.getState().items
  }

  it("empties Preview when the row cued after a Take is removed, so Take airs nothing", () => {
    const [first, second] = scheduleTwo()
    scheduleActions.takeItem(first.id)
    expect(useScheduleStore.getState().cuedItem?.id).toBe(second.id)

    useScheduleStore.getState().removeItem(second.id)
    expect(useBroadcastStore.getState().preview).toBeNull()
    const onAir = useBroadcastStore.getState().program
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().program).toBe(onAir)
  })

  it("empties Preview after a Take of something that isn't in the schedule", () => {
    scheduleTwo()
    scheduleActions.cueVerse(verse(1), "John 3:1")
    scheduleActions.commitLive()
    expect(programWords()).toEqual([verse(1).text])
    // The first row would be a guess, and the next Take would air it.
    expect(useScheduleStore.getState().cuedItem).toBeNull()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("empties Preview when the schedule is cleared under a cued row", () => {
    const [first] = scheduleTwo()
    scheduleActions.takeItem(first.id)
    useScheduleStore.getState().clearSchedule()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("keeps a one-off cue and its Preview when the schedule is cleared", () => {
    scheduleTwo()
    scheduleActions.cueVerse(verse(3), "John 3:3")
    const cued = useScheduleStore.getState().cuedItem
    useScheduleStore.getState().clearSchedule()
    expect(useScheduleStore.getState().cuedItem).toBe(cued)
    expect(previewWords()).toEqual([verse(3).text])
  })

  it("keeps Preview when the removed row is not the cued one", () => {
    const [first, second] = scheduleTwo()
    scheduleActions.selectItem(second.id)
    useScheduleStore.getState().removeItem(first.id)
    expect(useBroadcastStore.getState().preview).not.toBeNull()
  })
})

describe("a chapter row shown from Preview", () => {
  it("airs the row's words when Preview holds the same verse with other words", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    scheduleActions.cueVerse(verse(3, "Verse 3, partly"), "John 3:3")
    scheduleActions.showChapterVerse(CHAPTER[2])
    expect(programWords()).toEqual([CHAPTER[2].text])
  })

  it("takes nothing when Preview moved on to something that is not one verse", () => {
    scheduleActions.cuePassage([verse(1), verse(2)], "John 3:1-2")
    scheduleActions.showChapterVerse(CHAPTER[2])
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("airs the cued verse as it is when the row is that verse", () => {
    scheduleActions.cueVerse(CHAPTER[2], "John 3:3")
    const cued = useScheduleStore.getState().cuedItem
    scheduleActions.showChapterVerse(CHAPTER[2])
    expect(programWords()).toEqual([CHAPTER[2].text])
    expect(useScheduleStore.getState().liveItem).toBe(cued)
  })
})

describe("a double press of Take", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const store = useScheduleStore.getState()
    store.addMedia({ ...VIDEO, kind: "image", id: "first" })
    store.addMedia({ ...VIDEO, kind: "image", id: "second" })
  })
  afterEach(() => vi.useRealTimers())
  const onAir = () => useBroadcastStore.getState().programMedia?.id

  it("holds back the second press until the operator could see the next row", () => {
    const said = vi.spyOn(notify, "info")
    const [first, second] = useScheduleStore.getState().items
    scheduleActions.takeItem(first.id)
    // A phone's Show hears that this one went nowhere.
    expect(scheduleActions.commitLive()).toBe(false)
    expect(onAir()).toBe("first")
    expect(useScheduleStore.getState().cuedItem?.id).toBe(second.id)
    expect(said).toHaveBeenCalledWith("Preview just moved on", expect.anything())

    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(scheduleActions.commitLive()).toBe(true)
    expect(onAir()).toBe("second")
  })

  it("holds back a second Enter on the row Preview moved on to", () => {
    const [first, second] = useScheduleStore.getState().items
    scheduleActions.takeItem(first.id)
    expect(useScheduleStore.getState().cuedItem?.id).toBe(second.id)
    scheduleActions.showSlide(0)
    expect(onAir()).toBe("first")
  })

  it("says so when Preview no longer matches its item, and airs nothing", () => {
    const warned = vi.spyOn(notify, "warn")
    const [first] = useScheduleStore.getState().items
    scheduleActions.selectItem(first.id)
    useScheduleStore.setState({ cuedIndex: 3 })
    scheduleActions.commitLive()
    expect(onAir()).toBeUndefined()
    expect(warned).toHaveBeenCalledWith("Preview is out of date", expect.anything())
  })

  it("takes at once a row the operator cued themselves", () => {
    const [first, second] = useScheduleStore.getState().items
    scheduleActions.takeItem(first.id)
    scheduleActions.takeItem(second.id)
    expect(onAir()).toBe("second")
  })
})

describe("a video that goes on to the next item", () => {
  it("holds the last frame and says why when there is no next schedule item", () => {
    scheduleActions.cueMedia(VIDEO)
    scheduleActions.commitLive()
    const said = vi.spyOn(notify, "info")
    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia?.id).toBe(VIDEO.id)
    expect(said).toHaveBeenCalledWith(
      "The video ended",
      expect.objectContaining({
        detail: expect.stringContaining("no next item in the schedule"),
      }),
    )
  })

  it("holds its last frame when the next cue exists but Preview shows a different frame", () => {
    const store = useScheduleStore.getState()
    store.addMedia({ ...VIDEO, id: "first" })
    store.addMedia({ ...VIDEO, kind: "image", id: "second" })
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    useBroadcastStore
      .getState()
      .setPreview({ reference: "Other", segments: [{ text: "Other words" }] })

    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia?.id).toBe("first")
    expect(previewWords()).toEqual(["Other words"])
  })

  it("holds its last frame and says why when Preview no longer holds the next row", () => {
    const store = useScheduleStore.getState()
    store.addMedia({ ...VIDEO, id: "first" })
    store.addMedia({ ...VIDEO, kind: "image", id: "second" })
    const [first] = useScheduleStore.getState().items
    scheduleActions.takeItem(first.id)
    scheduleActions.cueVerse(verse(1), "John 3:1")
    const said = vi.spyOn(notify, "info")

    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia?.id).toBe("first")
    expect(said).toHaveBeenCalledWith("The video ended", expect.anything())
  })

  it("airs the next row as Preview has it, trim and all, and Preview moves on", () => {
    const store = useScheduleStore.getState()
    store.addMedia({ ...VIDEO, id: "first" })
    store.addMedia({ ...VIDEO, id: "second" })
    store.addMedia({ ...VIDEO, kind: "image", id: "third" })
    const [first, second, third] = useScheduleStore.getState().items
    scheduleActions.takeItem(first.id)
    expect(useScheduleStore.getState().cuedItem?.id).toBe(second.id)
    useBroadcastStore.getState().setPreviewMedia({ inPoint: 3, outPoint: 8 })

    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia).toMatchObject({
      id: "second",
      inPoint: 3,
      outPoint: 8,
    })
    expect(useScheduleStore.getState().cuedItem?.id).toBe(third.id)
  })
})

describe("a scheduled verse stepped through its chapter", () => {
  it("empties Preview when its row is removed, so Take airs nothing", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    useScheduleStore.getState().addScripture([verse(2)], "John 3:2")
    const [row] = useScheduleStore.getState().items
    scheduleActions.selectItem(row.id)
    scheduleActions.previewAdvance(1)
    await flush()
    expect(previewWords()).toEqual([verse(3).text])

    useScheduleStore.getState().removeItem(row.id)
    expect(useBroadcastStore.getState().preview).toBeNull()
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("empties Preview when the schedule is cleared", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    useScheduleStore.getState().addScripture([verse(2)], "John 3:2")
    const [row] = useScheduleStore.getState().items
    scheduleActions.selectItem(row.id)
    scheduleActions.previewAdvance(1)
    await flush()
    useScheduleStore.getState().clearSchedule()
    expect(useBroadcastStore.getState().preview).toBeNull()
  })

  it("keeps its schedule place, so Take cues the next row", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    const store = useScheduleStore.getState()
    store.addScripture([verse(2)], "John 3:2")
    store.addSong({
      id: 9,
      number: 9,
      title: "After",
      collection: "Hymnal",
      hymnalSlug: "h",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "after" }],
    })
    const [row, next] = useScheduleStore.getState().items
    scheduleActions.selectItem(row.id)
    scheduleActions.previewAdvance(1)
    await flush()
    expect(previewWords()).toEqual([verse(3).text])

    scheduleActions.commitLive()
    expect(programWords()).toEqual([verse(3).text])
    expect(useScheduleStore.getState().cuedItem?.id).toBe(next.id)
    expect(useBroadcastStore.getState().preview).not.toBeNull()
  })

  it("lets a video's go-on-to-next find the row after the stepped verse", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? CHAPTER : undefined),
    )
    const store = useScheduleStore.getState()
    store.addScripture([verse(2)], "John 3:2")
    store.addMedia({ ...VIDEO, kind: "image", id: "after" })
    const [row] = useScheduleStore.getState().items
    scheduleActions.takeItem(row.id)
    scheduleActions.liveAdvance(1)
    await flush()
    expect(programWords()).toEqual([verse(3).text])

    scheduleActions.liveNextItem()
    expect(useBroadcastStore.getState().programMedia?.id).toBe("after")
  })
})

afterEach(() => vi.restoreAllMocks())
