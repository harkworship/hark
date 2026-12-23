import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn(() => Promise.resolve()) }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
const fonts = vi.hoisted(() => ({ generation: 0, wide: false, loaded: new Set<() => void>() }))
// Hymn sections fit whole until a wider font loads, then go one line a slide.
vi.mock("./measure-canvas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./measure-canvas")>()),
  fontGeneration: () => fonts.generation,
  onFontsLoaded: (listener: () => void) => {
    fonts.loaded.add(listener)
    return () => {
      fonts.loaded.delete(listener)
    }
  },
  makeSongFits: () => (render: VerseRenderData) =>
    !fonts.wide || render.segments.flatMap((g) => g.text.split("\n")).length <= 1,
}))

import { island } from "@/engine/island"
import { snapshot } from "@/engine/remote-snapshot"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { fetchChapter, forgetChapters } from "@/lib/chapters"
import { songDesignOf } from "@/lib/song-style"
import { oneLineScriptureTheme } from "@/test/scripture-theme"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import {
  nextChapterVerse,
  scheduleActions,
  startDeckFollow,
  startSongFollow,
  useScheduleStore,
} from "@/stores/schedule-store"
import type { Presentation, Slide, Song, Verse } from "@/types"
import type { VerseRenderData } from "@/types/broadcast"
import { initStageSync, useStageStore } from "./stage-sync"
import { wordsOf, type StageData } from "./stage-text"

const slide = (id: string): Slide => ({
  id,
  background: { type: "solid", color: "#000000", gradient: null, image: null },
  elements: [],
})

const deck = (id: string, slides: string[]): Presentation => ({
  id,
  title: id,
  size: { w: 1920, h: 1080 },
  master: {
    background: { type: "solid", color: "#000", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  },
  slides: slides.map(slide),
  createdAt: 0,
  updatedAt: 0,
})

/** Every stage payload Hark has sent to the stage display, oldest first. */
function sent(): StageData[] {
  const calls = invokeMock.mock.calls as unknown as [string, { payload: StageData }][]
  return calls.filter(([cmd]) => cmd === "set_stage_data").map(([, a]) => a.payload)
}

/** The stage data Hark last sent to the stage display. */
const stage = (): StageData => sent()[sent().length - 1]

const verse = (n: number, text: string): Verse => ({
  id: n,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: n,
  text,
})

/** get_chapter answers with `chapter`, or fails when it is null. */
function chapterReply(chapter: Verse[] | null) {
  forgetChapters()
  invokeMock.mockImplementation(((cmd: string) =>
    cmd !== "get_chapter"
      ? Promise.resolve()
      : chapter
        ? Promise.resolve(chapter)
        : Promise.reject(new Error("database is locked"))) as () => Promise<void>)
}

beforeEach(() => {
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useOutputStore.setState(useOutputStore.getInitialState(), true)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  usePresentationStore.setState({ items: [] })
  useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
})

describe("a stage display that Hark couldn't reach", () => {
  const down = () =>
    invokeMock.mockImplementation(((cmd: string) =>
      cmd === "set_stage_data"
        ? Promise.reject(new Error("no window"))
        : Promise.resolve()) as () => Promise<void>)
  const up = () => invokeMock.mockImplementation(() => Promise.resolve())
  const settled = () => new Promise<void>((done) => setTimeout(done))
  const told = () => island.get().errors.find((n) => n.id === "stage-push")

  beforeEach(async () => {
    up()
    initStageSync()
    useStageStore.getState().setMessage("")
    await settled()
    useOutputStore.setState({ stageOpen: true })
  })
  afterEach(() => {
    up()
    useStageStore.getState().setMessage("")
    useOutputStore.setState({ stageOpen: false })
  })

  it("is said while it is open, and Try again sends what it missed", async () => {
    down()
    useStageStore.getState().setMessage("Two minutes left")
    await settled()
    expect(told()?.title).toBe("The stage display didn't update")
    up()
    const before = sent().length
    told()?.action?.run()
    await settled()
    expect(sent()).toHaveLength(before + 1)
    expect(stage().message).toBe("Two minutes left")
    expect(told()).toBeUndefined()
  })

  it("gets the same words again with the next change, since it never had them", async () => {
    down()
    useStageStore.getState().setMessage("Two minutes left")
    await settled()
    up()
    const before = sent().length
    // Nothing the stage shows changed, which on its own sends nothing.
    useScheduleStore.setState({ cuedIndex: 0 })
    await settled()
    expect(sent()).toHaveLength(before + 1)
    expect(stage().message).toBe("Two minutes left")
    useScheduleStore.setState({ cuedIndex: 1 })
    expect(sent()).toHaveLength(before + 1)
  })

  it("gets what it missed while it was closed as it opens", async () => {
    useOutputStore.setState({ stageOpen: false })
    down()
    useStageStore.getState().setMessage("Two minutes left")
    await settled()
    up()
    useOutputStore.setState({ stageOpen: true })
    expect(stage()).toMatchObject({ message: "Two minutes left", shown: true })
    await settled()
    useOutputStore.setState({ stageOpen: false })
    expect(stage().shown).toBe(false)
  })

  it("is not mentioned while it is closed", async () => {
    useOutputStore.setState({ stageOpen: false })
    down()
    useStageStore.getState().setMessage("Two minutes left")
    await settled()
    expect(told()).toBeUndefined()
  })
})

/** A hymn of two sections, each two lines. */
const hymn: Song = {
  id: 7,
  number: 7,
  title: "Test Hymn",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    { position: 0, label: "Verse 1", kind: "verse", text: "line a\nline b" },
    { position: 1, label: "Refrain", kind: "refrain", text: "ref a\nref b" },
  ],
}

const hymnTheme = (id: string, titleSlide: boolean) => {
  const base = BUILTIN_THEMES[1]
  return { ...base, id, song: { ...songDesignOf(base), titleSlide } }
}

describe("stage Next", () => {
  it("drops a next deck whose slides were all hidden in the Studio", () => {
    const a = deck("a", ["a1"])
    const b = deck("b", ["b1", "b2"])
    usePresentationStore.getState().upsert(a)
    usePresentationStore.getState().upsert(b)
    useScheduleStore.getState().addPresentation(a)
    useScheduleStore.getState().addPresentation(b)
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    initStageSync()
    expect(stage().next).toEqual({ label: "Slide 1", text: "" })
    const sends = invokeMock.mock.calls.length

    usePresentationStore
      .getState()
      .upsert({ ...b, slides: b.slides.map((s) => ({ ...s, hidden: true })) })
    expect(stage().next).toBeNull()
    // Next passes over the hidden deck too, so A stays on air.
    scheduleActions.nextSlide()
    expect(useBroadcastStore.getState().programSlide?.id).toBe("a1")

    // An unrelated save that leaves Next as it is sends nothing new.
    usePresentationStore.getState().upsert(deck("c", ["c1"]))
    expect(invokeMock.mock.calls.length).toBe(sends + 1)
  })

  it("hiding a slide before the live one sends no empty Next on the way", () => {
    const d = deck("d", ["s1", "s2", "s3"])
    usePresentationStore.getState().upsert(d)
    useScheduleStore.getState().addPresentation(d)
    scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
    // The app starts the stage sync before the deck follow, so it hears a save first.
    initStageSync()
    const stop = startDeckFollow()
    try {
      scheduleActions.selectSlide(1)
      expect(stage().next).toEqual({ label: "Slide 3", text: "" })
      const before = sent().length

      const [s1, s2, s3] = d.slides
      usePresentationStore.getState().upsert({ ...d, slides: [{ ...s1, hidden: true }, s2, s3] })
      // s2 is on air at 1 of 2 now, so Next is s3 at 2 of 2, and nothing else went out.
      expect(
        sent()
          .slice(before)
          .map((p) => p.next),
      ).toEqual([{ label: "Slide 2", text: "" }])
    } finally {
      stop()
    }
  })

  it("sends a new Next when a font loads and splits the live hymn", async () => {
    const theme = hymnTheme("song-plain", false)
    useBroadcastStore.setState({ themes: [theme], songThemeId: theme.id })
    initStageSync()
    const stop = startSongFollow()
    try {
      scheduleActions.cueSong(hymn, 0)
      scheduleActions.commitLive()
      expect(stage().next).toEqual({ label: "Refrain", text: "ref a\nref b" })

      fonts.wide = true
      fonts.generation++
      for (const listener of [...fonts.loaded]) listener()
      await Promise.resolve()
      // The room still sees all of Verse 1, so Next is the refrain's first line.
      expect(stage().next).toEqual({ label: "Refrain a", text: "ref a" })
    } finally {
      stop()
      fonts.wide = false
      fonts.generation++
    }
  })

  it("names the first page of the next verse, as Next airs it, after a single verse", async () => {
    const chapter = [verse(16, "Start"), verse(17, "alpha beta gamma delta epsilon zeta eta theta")]
    // A verse too long for one page of this theme splits in two.
    const theme = oneLineScriptureTheme("narrow", 18)
    useBroadcastStore.setState({ themes: [theme], scriptureThemeId: theme.id })
    invokeMock.mockImplementation(((cmd: string) =>
      Promise.resolve(cmd === "get_chapter" ? chapter : undefined)) as () => Promise<void>)
    forgetChapters()
    try {
      useScheduleStore.getState().addScripture([chapter[0]], "John 3:16")
      useScheduleStore.getState().addPresentation(deck("after", ["x1"]))
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      initStageSync()
      // The Slides piece has the chapter open.
      await fetchChapter(1, 43, 3)
      // Next reads on through the chapter, never to the deck after it.
      const named = stage().next?.text
      const phone = snapshot().next
      scheduleActions.nextSlide()
      const aired = useBroadcastStore.getState().program?.segments.map((x) => x.text)
      expect(aired).toHaveLength(1)
      expect(chapter[1].text.startsWith(aired![0])).toBe(true)
      expect(aired![0]).not.toBe(chapter[1].text)
      expect(named).toBe(aired![0])
      expect(phone).toMatchObject({ title: "John 3:17", text: aired![0] })
    } finally {
      invokeMock.mockImplementation(() => Promise.resolve())
      forgetChapters()
    }
  })

  // The live deck stays as it is in each of these, and only how the row after
  // it splits changes.
  describe("when the next row is split another way", () => {
    const WORDS = "In the beginning was the Word, and the Word was with God, and the Word was God."
    const wide = { ...BUILTIN_THEMES[0], id: "wide" }
    const bigger = { ...wide, verseText: { ...wide.verseText, fontSize: 200 } }
    const themes = [
      wide,
      oneLineScriptureTheme("narrow", 18),
      hymnTheme("plain", false),
      hymnTheme("titled", true),
    ]
    const passage = () =>
      useScheduleStore.getState().addScripture(
        [1, 2, 3, 4, 5, 6].map((n) => verse(n, `${WORDS} ${WORDS}`)),
        "John 3:1-6",
      )
    const song = () => useScheduleStore.getState().addSong(hymn)
    const squareScreen = () =>
      useOutputStore.setState({
        monitor: {
          name: "Projector",
          position: { x: 0, y: 0 },
          size: { width: 1080, height: 1080 },
        },
      })
    const passageOnSquare = () => {
      squareScreen()
      passage()
    }

    beforeEach(() => {
      useBroadcastStore.setState({ themes, scriptureThemeId: "wide", songThemeId: "plain" })
      useScheduleStore.getState().addPresentation(deck("a", ["a1"]))
      initStageSync()
    })

    it.each([
      [
        "scripture theme",
        passage,
        () => useBroadcastStore.setState({ scriptureThemeId: "narrow" }),
      ],
      ["edit to its theme", passage, () => useBroadcastStore.setState({ themes: [bigger] })],
      ["song theme", song, () => useBroadcastStore.setState({ songThemeId: "titled" })],
      ["screen shape", passage, squareScreen],
      ["Word size", passage, () => useSettingsStore.setState({ wordSize: 170 })],
      [
        "Keep words large",
        passageOnSquare,
        () => useSettingsStore.setState({ keepWordsLarge: false }),
      ],
    ])("names the words that come up next after a change of %s", (_, add, change) => {
      add()
      const [first, second] = useScheduleStore.getState().items
      scheduleActions.takeItem(first.id)
      const before = stage().next
      change()
      const named = stage().next
      expect(named).not.toEqual(before)
      scheduleActions.takeItem(second.id)
      expect(named?.text).toBe(wordsOf(useBroadcastStore.getState().program!))
    })
  })

  it("keeps Next while the screen is blank, and names the row after once it is cleared", () => {
    useScheduleStore.getState().addPresentation(deck("a", ["a1", "a2"]))
    useScheduleStore.getState().addPresentation(deck("b", ["b1"]))
    initStageSync()
    for (const blank of [false, true]) {
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      if (blank) useBroadcastStore.getState().toggleBlack()
      expect(stage().next?.label).toBe("Slide 2")
      useBroadcastStore.getState().clearProgram()
      expect(stage().next?.label).toBe("Slide 1")
    }
  })

  describe("at the end of the plan, and off it", () => {
    const plan = (...ids: string[]) => {
      for (const id of ids) {
        const d = deck(id, [`${id}1`])
        usePresentationStore.getState().upsert(d)
        useScheduleStore.getState().addPresentation(d)
      }
      initStageSync()
      return useScheduleStore.getState().items.map((i) => i.id)
    }
    const words = (id: string, text: string) => ({
      ...deck(id, []),
      slides: [{ ...slide(`${id}1`), elements: [textBox(text)] }],
    })
    const textBox = (text: string) =>
      ({ id: "t", type: "text", text, x: 0, y: 0, w: 1, h: 1 }) as unknown as Slide["elements"][0]

    it("says the plan is over only on its last item", () => {
      const [a, b] = plan("a", "b")
      scheduleActions.takeItem(a)
      expect(stage()).toMatchObject({ next: { label: "Slide 1" }, planOver: false })
      scheduleActions.takeItem(b)
      expect(stage()).toMatchObject({ next: null, planOver: true })
      // Blank holds it, and nothing comes after it either way.
      useBroadcastStore.getState().toggleBlack()
      expect(stage()).toMatchObject({ next: null, planOver: true })
    })

    it("says neither before anything is on screen, unless Preview holds something", () => {
      const [a] = plan("a", "b")
      expect(stage()).toMatchObject({ next: null, planOver: false })
      scheduleActions.selectItem(a)
      expect(stage()).toMatchObject({ next: { label: "Slide 1" }, planOver: false })
      scheduleActions.clearCue()
      expect(stage()).toMatchObject({ next: null, planOver: false })
    })

    it("names what Preview holds after something that isn't in the plan", () => {
      const [, b] = plan("a", "b")
      scheduleActions.cuePresentation(words("off", "Notices"), 0)
      scheduleActions.commitLive()
      // Taking it emptied Preview, so Show would put nothing up.
      expect(stage()).toMatchObject({ next: null, planOver: false })
      scheduleActions.selectItem(b)
      expect(stage()).toMatchObject({ next: { label: "Slide 1" }, planOver: false })
      // Only the booth's Show reaches it, so the phone names nothing.
      expect(snapshot().next).toBeNull()
    })

    it("gives the next slide's words to the stage and the phone, a filled box's too", () => {
      const d = deck("a", ["a1", "a2"])
      const pill = {
        id: "p",
        type: "shape",
        text: { text: "Please stand" },
      } as unknown as Slide["elements"][0]
      d.slides[1] = { ...d.slides[1], elements: [textBox("Hymn 108"), pill] }
      usePresentationStore.getState().upsert(d)
      useScheduleStore.getState().addPresentation(d)
      initStageSync()
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      expect(stage().next).toEqual({ label: "Slide 2", text: "Hymn 108   Please stand" })
      expect(snapshot().next?.text).toBe("Hymn 108   Please stand")
    })

    it("names what Preview holds under a countdown, even after the last item", () => {
      const [a, b] = plan("a", "b")
      scheduleActions.takeItem(b)
      const endsAtEpochMs = Date.now() + 60_000
      useBroadcastStore.getState().startCountdown({ endsAtEpochMs, message: "", onZero: "black" })
      expect(stage()).toMatchObject({ next: null, planOver: false })
      scheduleActions.selectItem(a)
      expect(stage()).toMatchObject({ next: { label: "Slide 1" }, planOver: false })
    })
  })

  describe("after a single verse", () => {
    const chapter = [verse(16, "Start"), verse(17, "End")]
    beforeEach(() => {
      useScheduleStore.getState().addScripture([chapter[0]], "John 3:16")
      useScheduleStore.getState().addPresentation(deck("after", ["x1"]))
    })
    afterEach(() => {
      invokeMock.mockImplementation(() => Promise.resolve())
      forgetChapters()
    })

    it("names the row after the verse once Next has stepped to the chapter's last verse", async () => {
      chapterReply(chapter)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      initStageSync()
      await fetchChapter(1, 43, 3)
      scheduleActions.nextSlide()
      expect(useBroadcastStore.getState().program?.segments.map((x) => x.text)).toEqual(["End"])
      // Only the booth's Show reaches the deck, so the phone names nothing.
      expect(stage().next).toEqual({ label: "Slide 1", text: "" })
      expect(snapshot().next).toBeNull()
    })

    it("doesn't call the plan over while the last verse's chapter loads", async () => {
      chapterReply(chapter)
      useScheduleStore.getState().removeItem(useScheduleStore.getState().items[1].id)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      initStageSync()
      expect(stage()).toMatchObject({ next: null, planOver: false })
      await fetchChapter(1, 43, 3)
      expect(stage()).toMatchObject({ next: { text: "End" }, planOver: false })
      scheduleActions.nextSlide()
      expect(stage()).toMatchObject({ next: null, planOver: true })
    })

    it("stops waiting for a chapter that fails to load, and asks for it once", async () => {
      chapterReply(null)
      const calls = invokeMock.mock.calls as unknown as [string][]
      const asked = () => calls.filter(([cmd]) => cmd === "get_chapter")
      const before = asked().length
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      initStageSync()
      await new Promise((r) => setTimeout(r, 0))
      expect(stage().next).toEqual({ label: "Slide 1", text: "" })
      expect(asked().length - before).toBe(1)
    })

    it("builds the next verse once, however often it is asked for", async () => {
      chapterReply(chapter)
      scheduleActions.takeItem(useScheduleStore.getState().items[0].id)
      await fetchChapter(1, 43, 3)
      const live = useScheduleStore.getState().liveItem!
      expect(nextChapterVerse(live)).toBe(nextChapterVerse(live))
    })
  })
})
