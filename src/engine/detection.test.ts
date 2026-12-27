// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
  DetectionResult,
  MediaItem,
  ReadingAdvance,
  ScheduleItem,
  Song,
  SongDetectionResult,
  Verse,
} from "@/types"
import type { Slide } from "@/types/presentation"
import { bibleActions } from "@/search/bible"
import { useBibleStore } from "@/stores/bible-store"
import { isHeld, isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { programSourceKey, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import {
  COOLDOWN_MS,
  handleDetections,
  handleReadingAdvance,
  handleSongDetections,
  startDetectionEvents,
} from "./detection"
import { forgetChapters } from "@/lib/chapters"
import { startHeardShown } from "./heard-shown"
import { showTopHeard } from "./heard-today"
import { island, SETTLE_MS } from "./island"
import { startKeymap } from "./keymap"
import { transcription } from "./transcription"

const pending = new Map<number, (v: Verse | null) => void>()
/** The reason get_verse can't read any verse, when a test sets it. */
let versesFail: string | null = null
/** What get_song answers with instead of the song, when a test sets it. */
let songAnswer: (() => Promise<Song | null>) | null = null
/** Chapters get_chapter answers with, by `book:chapter`. */
const chapters = new Map<string, Verse[]>()
const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { verse: number; bookNumber: number; chapter: number }) =>
    cmd === "get_verse"
      ? versesFail
        ? Promise.reject(versesFail)
        : new Promise((resolve) => pending.set(args.verse, resolve))
      : cmd === "get_chapter"
        ? Promise.resolve(chapters.get(`${args.bookNumber}:${args.chapter}`) ?? [])
        : cmd === "get_song"
          ? (songAnswer?.() ??
            Promise.resolve({
              id: 250,
              title: "Amazing Grace",
              number: 250,
              sections: [
                { position: 0, label: "Verse 1", kind: "verse", text: "Amazing grace\nhow sweet" },
              ],
            }))
          : Promise.resolve(null),
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

function detection(verse: number, source: DetectionResult["source"] = "direct"): DetectionResult {
  return {
    verse_ref: `John 3:${verse}`,
    verse_text: "",
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse,
    confidence: 0.95,
    source,
    auto_queued: true,
    transcript_snippet: "",
    is_chapter_only: false,
    translation_id: 1,
  }
}

function verse(n: number): Verse {
  return {
    id: n,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: 3,
    verse: n,
    text: `verse ${n}`,
  }
}

beforeEach(() => {
  pending.clear()
  versesFail = null
  songAnswer = null
  chapters.clear()
  forgetChapters()
  island.reset()
  useBibleStore.setState(useBibleStore.getInitialState(), true)
  useScheduleStore.setState(useScheduleStore.getInitialState(), true)
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useDetectionStore.getState().clearDetections()
  useSettingsStore.setState({
    autoTake: false,
    addHeardToSchedule: true,
    confidenceThreshold: 0.8,
    // Set up, so first launch isn't showing.
    setupDone: true,
  })
  // Hands-off mode remembers its last take, so each test starts well after it.
  now += 60_000
  vi.spyOn(Date, "now").mockImplementation(() => now)
})

let now = 1_000_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const BASE = { source: "manual", confidence: 1, addedAt: 0 } as const

/** Program shows this schedule item, on a slide with these verses (all of a passage by default). */
function putOnAir(item: ScheduleItem, onSlide?: number[]) {
  const shown = onSlide ?? (item.kind === "scripture" ? item.verses.map((v) => v.verse) : [])
  useScheduleStore.setState({ liveItem: item })
  useBroadcastStore.setState({
    program: { reference: "", segments: shown.map((n) => ({ verseNumber: n, text: "" })) },
    programKind: item.kind === "song" ? "song" : "scripture",
    programMedia: null,
    programSlide: null,
    programCountdown: null,
    programSource: programSourceKey(item, 0),
  })
}

const heardTitles = () => island.get().heard.map((h) => h.title)

/**
 * Count each time something goes on screen. A held take still runs through
 * Take; a heard Show or a hands-off hit puts the words up and leaves Preview.
 */
function spyShows() {
  const shown = vi.fn()
  vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => shown())
  vi.spyOn(scheduleActions, "showVerse").mockImplementation(() => shown())
  vi.spyOn(scheduleActions, "showPassage").mockImplementation(() => shown())
  vi.spyOn(scheduleActions, "showSong").mockImplementation(() => shown())
  return shown
}

describe("handleDetections", () => {
  it("puts the newer verse first on the heard card when an older lookup finishes last", async () => {
    const older = handleDetections([detection(16)])
    const newer = handleDetections([detection(17)])
    pending.get(17)!(verse(17))
    await newer
    pending.get(16)!(verse(16))
    await older

    expect(heardTitles()).toEqual(["John 3:17", "John 3:16"])
    // Nothing reaches Preview until the operator asks for it.
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    // Both are still queued in the schedule.
    const refs = useScheduleStore
      .getState()
      .items.flatMap((i) => (i.kind === "scripture" ? [i.verses[0]?.verse] : []))
    expect(refs.sort()).toEqual([16, 17])
  })

  it("keeps the newer lookup of a verse when an older one for it finishes last", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    useBibleStore.setState({ activeTranslationId: 1 })
    const older = handleDetections([detection(16)])
    const olderLookup = pending.get(16)!
    // The operator switches translation, and the verse is heard again.
    useBibleStore.setState({ activeTranslationId: 2 })
    const newer = handleDetections([detection(16)])
    pending.get(16)!({ ...verse(16), translation_id: 2, text: "new translation" })
    await newer
    olderLookup({ ...verse(16), translation_id: 1, text: "old translation" })
    await older

    expect(island.get().heard.map((h) => h.text)).toEqual(["new translation"])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    // The real Take: Program shows the newer translation.
    expect(useBroadcastStore.getState().program?.segments[0]?.text).toContain("new translation")
  })

  it("labels a refined chapter item with the translation of its new words, in Preview and on air", async () => {
    const translation = (id: number, abbreviation: string) => ({
      id,
      abbreviation,
      title: abbreviation,
      language: "en",
      is_copyrighted: false,
      is_downloaded: true,
      built_in: true,
    })
    useBibleStore.setState({
      translations: [translation(1, "KJV"), translation(3, "NIV")],
      activeTranslationId: 1,
    })
    // "John 3" queues a chapter-only item in KJV.
    const chapter = handleDetections([
      { ...detection(1), verse_ref: "John 3", is_chapter_only: true },
    ])
    pending.get(1)!({ ...verse(1), text: "KJV words" })
    await chapter
    // "Read in NIV", then "verse 16" refines that item with NIV words.
    useBibleStore.setState({ activeTranslationId: 3 })
    const hit = handleDetections([detection(16)])
    pending.get(16)!({ ...verse(16), translation_id: 3, text: "NIV words" })
    await hit

    const [item] = useScheduleStore.getState().items
    expect(item?.kind === "scripture" && item.verses[0]).toMatchObject({
      verse: 16,
      text: "NIV words",
      translation_id: 3,
    })
    scheduleActions.selectItem(item!.id)
    const preview = useBroadcastStore.getState().preview
    expect(preview?.reference).toBe("John 3:16 (NIV)")
    expect(preview?.segments[0]?.text).toBe("NIV words")
    scheduleActions.commitLive()
    const program = useBroadcastStore.getState().program
    expect(program?.reference).toBe("John 3:16 (NIV)")
    expect(program?.segments[0]?.text).toBe("NIV words")
  })

  it("moves a chapter item to the chapter of the verse that refines it", async () => {
    const romans = (chapter: number, n: number, chapterOnly = false): DetectionResult => ({
      ...detection(n),
      verse_ref: chapterOnly ? `Romans ${chapter}` : `Romans ${chapter}:${n}`,
      book_name: "Romans",
      book_number: 45,
      chapter,
      is_chapter_only: chapterOnly,
    })
    const words = (chapter: number, n: number): Verse => ({
      ...verse(n),
      book_number: 45,
      book_name: "Romans",
      chapter,
      text: `Romans ${chapter}:${n} words`,
    })
    // "Romans 8" queues a chapter item, then "Romans 12:1" refines it.
    const chapter = handleDetections([romans(8, 1, true)])
    pending.get(1)!(words(8, 1))
    await chapter
    const refine = handleDetections([romans(12, 1)])
    pending.get(1)!(words(12, 1))
    await refine

    const [item] = useScheduleStore.getState().items
    expect(item?.kind === "scripture" && item.reference).toBe("Romans 12:1")
    expect(item?.kind === "scripture" && item.verses[0]).toMatchObject({ chapter: 12, verse: 1 })
    scheduleActions.selectItem(item!.id)
    expect(useBroadcastStore.getState().preview?.reference).toMatch(/^Romans 12:1\b/)
    scheduleActions.commitLive()
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^Romans 12:1\b/)

    // On air, so hearing it again offers nothing.
    island.reset()
    const again = handleDetections([romans(12, 1)])
    pending.get(1)!(words(12, 1))
    await again
    expect(island.get().heard).toEqual([])
  })

  it("does not let a semantic batch cancel a direct hit still being looked up", async () => {
    const direct = handleDetections([detection(16)])
    const semantic = handleDetections([detection(5, "vector")])
    pending.get(5)!(verse(5))
    await semantic
    pending.get(16)!(verse(16))
    await direct

    expect(heardTitles()).toEqual(["John 3:16"])
  })

  it("previews or shows the heard verse only when asked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const take = spyShows()
    const done = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await done

    expect(island.get().heard[0]?.text).toBe("verse 16")
    expect(take).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(take).toHaveBeenCalledTimes(1)
    expect(island.get().heard).toEqual([])
  })

  it("says Maybe from the confidence, not from the backend's cooldown", async () => {
    // A second clear reference inside the cooldown comes without auto_queued.
    const sure = handleDetections([{ ...detection(16), auto_queued: false }])
    pending.get(16)!(verse(16))
    await sure
    const unsure = handleDetections([{ ...detection(17), confidence: 0.6, auto_queued: true }])
    pending.get(17)!(verse(17))
    await unsure

    const maybe = Object.fromEntries(island.get().heard.map((h) => [h.title, h.maybe]))
    expect(maybe).toEqual({ "John 3:16": false, "John 3:17": true })
  })

  it("doesn't offer a verse Program already shows", async () => {
    putOnAir({
      ...BASE,
      id: "s1",
      kind: "scripture",
      reference: "John 3:16",
      verses: [verse(16)],
    })
    const done = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await done
    expect(island.get().heard).toEqual([])

    // Blanked, it is no longer on air, so it is offered.
    useBroadcastStore.setState({ program: null })
    const again = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await again
    expect(heardTitles()).toEqual(["John 3:16"])
  })

  it("offers the verse on air again in another translation, but not in the same one", async () => {
    useBibleStore.setState({ activeTranslationId: 1 })
    putOnAir({ ...BASE, id: "s1", kind: "scripture", reference: "John 3:16", verses: [verse(16)] })
    // The operator picks NIV and the preacher repeats the reference.
    useBibleStore.setState({ activeTranslationId: 3 })
    const niv = handleDetections([{ ...detection(16), translation_id: 3 }])
    pending.get(16)!({ ...verse(16), translation_id: 3, text: "NIV words" })
    await niv
    expect(island.get().heard.map((h) => h.text)).toEqual(["NIV words"])

    island.reset()
    useBibleStore.setState({ activeTranslationId: 1 })
    const kjv = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await kjv
    expect(island.get().heard).toEqual([])
  })

  it("offers no words under a Bible they are not in when the lookup fails", async () => {
    const translation = (id: number, abbreviation: string) => ({
      id,
      abbreviation,
      title: abbreviation,
      language: "en",
      is_copyrighted: false,
      is_downloaded: true,
      built_in: true,
    })
    useBibleStore.setState({
      translations: [translation(1, "KJV"), translation(3, "NIV")],
      activeTranslationId: 1,
    })
    // Heard in KJV. The picker moves to NIV before the lookup, which fails.
    const kjvHit = { ...detection(16), verse_text: "For God so loved", translation_id: 1 }
    useBibleStore.setState({ activeTranslationId: 3 })
    const after = handleDetections([kjvHit])
    pending.get(16)!(null)
    await after
    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])

    // In the Bible it was heard in, the detection's own words stand in, under their own name.
    useBibleStore.setState({ activeTranslationId: 1 })
    const same = handleDetections([kjvHit])
    pending.get(16)!(null)
    await same
    expect(island.get().heard).toMatchObject([{ text: "For God so loved", tag: "KJV" }])
    const [item] = useScheduleStore.getState().items
    expect(item?.kind === "scripture" && item.verses[0]?.translation_id).toBe(1)
  })

  it("offers nothing for a verse with no words when the lookup fails", async () => {
    // John 3:99, or a verse this Bible leaves out: the detector sends no words.
    useBibleStore.setState({ activeTranslationId: 1 })
    const take = spyShows()
    const blank = { ...detection(99), verse_text: " \n" }
    const offered = handleDetections([blank])
    pending.get(99)!(null)
    await offered
    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])

    // Hands-off mode does not take it live either.
    useSettingsStore.setState({ autoTake: true })
    const handsOff = handleDetections([blank])
    pending.get(99)!(null)
    await handsOff
    expect(take).not.toHaveBeenCalled()
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("offers a verse from a later slide of the passage on air", async () => {
    const passage: ScheduleItem = {
      ...BASE,
      id: "s1",
      kind: "scripture",
      reference: "John 3:16-18",
      verses: [verse(16), verse(17), verse(18)],
    }
    // The first slide holds 16 and 17. Verse 18 is on the next one.
    putOnAir(passage, [16, 17])
    const onSlide = handleDetections([detection(17)])
    pending.get(17)!(verse(17))
    await onSlide
    expect(island.get().heard).toEqual([])

    const later = handleDetections([detection(18)])
    pending.get(18)!(verse(18))
    await later
    expect(heardTitles()).toEqual(["John 3:18"])
  })

  it("takes a confident hit live in hands-off mode without asking", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9 })
    const done = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await done

    expect(take).toHaveBeenCalledTimes(1)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(island.get().heard).toEqual([])
  })

  it("never takes live or opens a heard card during setup's Try it, even in hands-off mode", async () => {
    // A heard card would outlive setup, and its Show reaches the room.
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9, setupDone: false })
    await handleDetections([detection(16)])

    expect(pending.has(16)).toBe(false)
    expect(take).not.toHaveBeenCalled()
    expect(heardTitles()).toEqual([])
  })

  it("keeps a verse heard in Try it off the screen and the island after Open Hark", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9, setupDone: false })
    const done = handleDetections([detection(16)])
    useSettingsStore.setState({ setupDone: true })
    await done

    expect(take).not.toHaveBeenCalled()
    expect(heardTitles()).toEqual([])
  })

  it("asks about a hit hands-off mode may not take on its own", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9 })
    const done = handleDetections([{ ...detection(16), auto_queued: false }])
    pending.get(16)!(verse(16))
    await done

    expect(take).not.toHaveBeenCalled()
    expect(heardTitles()).toEqual(["John 3:16"])
  })
})

describe("a verse whose words can't be read", () => {
  beforeEach(() => {
    versesFail = "database is locked"
  })

  it("says it was heard, rather than nothing at all", async () => {
    await handleDetections([detection(16)])
    expect(heardTitles()).toEqual([])
    expect(island.get().notice).toMatchObject({
      tone: "warn",
      title: "Heard John 3:16, but couldn't open it",
    })
  })

  it("still offers it when the detector sent its words", async () => {
    await handleDetections([{ ...detection(16), verse_text: "For God so loved" }])
    expect(heardTitles()).toEqual(["John 3:16"])
    expect(island.get().notice).toBeNull()
  })

  it("says nothing about one it was unsure of, or only suggests", async () => {
    await handleDetections([{ ...detection(16), confidence: 0.5 }])
    await handleDetections([detection(17, "vector")])
    expect(island.get().notice).toBeNull()
  })

  it("says nothing about a verse or passage the room can already see", async () => {
    useBibleStore.setState({ activeTranslationId: 1 })
    const verses = [verse(16), verse(17)]
    putOnAir({ ...BASE, id: "s1", kind: "scripture", reference: "John 3:16-17", verses })
    await handleDetections([{ ...detection(16), verse_end: 17 }])
    expect(island.get().notice).toBeNull()

    // The next one isn't up, so it is worth looking for.
    await handleDetections([detection(18)])
    expect(island.get().notice).toMatchObject({ title: "Heard John 3:18, but couldn't open it" })
  })

  it("says nothing when a newer verse has been heard since", async () => {
    const older = handleDetections([detection(16)])
    versesFail = null
    const newer = handleDetections([detection(17)])
    await older
    expect(island.get().notice).toBeNull()
    pending.get(17)?.(verse(17))
    await newer
    expect(heardTitles()).toEqual(["John 3:17"])
  })
})

describe("detection settings", () => {
  const scheduled = () =>
    useScheduleStore
      .getState()
      .items.flatMap((i) => (i.kind === "scripture" ? [i.verses[0]?.verse] : []))

  async function hear(d: DetectionResult) {
    const done = handleDetections([d])
    pending.get(d.verse)!(verse(d.verse))
    await done
  }

  it("keeps heard verses out of the schedule when Settings says so", async () => {
    useSettingsStore.setState({ addHeardToSchedule: false })
    await hear(detection(16))
    expect(heardTitles()).toEqual(["John 3:16"])
    expect(scheduled()).toEqual([])
  })

  it("keeps a verse heard in setup's Try it off the island and out of the saved schedule", async () => {
    await hear(detection(16))
    expect(scheduled()).toHaveLength(1)
    useScheduleStore.setState({ items: [] })
    useSettingsStore.setState({ setupDone: false })
    await handleDetections([detection(17)])
    expect(heardTitles()).not.toContain("John 3:17")
    expect(scheduled()).toEqual([])
  })

  it("calls a hit below the threshold Maybe and leaves it out of the schedule", async () => {
    useSettingsStore.setState({ confidenceThreshold: 0.97 })
    await hear(detection(16))
    expect(island.get().heard[0]?.maybe).toBe(true)
    expect(scheduled()).toEqual([])
  })

  it("waits out the cooldown before taking another hit live", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true })
    await hear(detection(16))
    now += 1000
    await hear(detection(17))

    expect(take).toHaveBeenCalledTimes(1)
    expect(heardTitles()).toEqual(["John 3:17"])

    now += 2500
    await hear(detection(18))
    expect(take).toHaveBeenCalledTimes(2)
  })
})

describe("reading mode in hands-off mode", () => {
  const advance = (n: number): ReadingAdvance => ({
    book_number: 43,
    book_name: "John",
    translation_id: 1,
    chapter: 3,
    verse: n,
    verse_text: `verse ${n}`,
    reference: `John 3:${n}`,
    confidence: 0.9,
  })

  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  /** Move the clock on, running any timers that come due. */
  const wait = (ms: number) => {
    now += ms
    vi.advanceTimersByTime(ms)
  }

  /** The verse in Preview each time something was taken live. */
  function takes() {
    const live: Array<number | undefined> = []
    const push = () => void live.push(useBibleStore.getState().selectedVerse?.verse)
    vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => (push(), true))
    vi.spyOn(scheduleActions, "showVerse").mockImplementation(push)
    return live
  }

  it("takes a verse read inside the cooldown live when the cooldown ends", () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))

    expect(live).toEqual([16])
    // The panel follows the reading at once.
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(17)

    wait(1999)
    expect(live).toEqual([16])
    wait(1)
    expect(live).toEqual([16, 17])
  })

  it("takes only the newest of several verses read inside the cooldown", () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    wait(500)
    handleReadingAdvance(advance(18))
    wait(5000)

    expect(live).toEqual([16, 18])
  })

  it("drops the waiting verse when a newer hit is heard", async () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    const done = handleDetections([detection(20)])
    pending.get(20)!(verse(20))
    await done
    wait(5000)

    expect(live).toEqual([16])
    expect(heardTitles()).toEqual(["John 3:20"])
  })

  it("drops the waiting verse when the operator takes something live by hand", () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    useBroadcastStore.setState({ program: { reference: "Psalm 23:1", segments: [] } })
    wait(5000)

    expect(live).toEqual([16])
  })

  it("drops the waiting verse when the operator changes Preview", () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    useBibleStore.getState().selectVerse(verse(40))
    wait(5000)

    expect(live).toEqual([16])
  })

  describe("with the real take", () => {
    const hymn: Song = {
      id: 1,
      number: 1,
      title: "Praise to the Lord",
      collection: "SDA Hymnal",
      hymnalSlug: "sda",
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "Praise to the Lord" }],
    }
    const onAir = () => useBroadcastStore.getState().program?.reference.replace(/ \(.*\)$/, "")

    beforeEach(() => {
      useScheduleStore.setState({ cuedItem: null, cuedIndex: 0, liveItem: null })
      useBroadcastStore.setState({ preview: null, previewMedia: null, previewSlide: null })
      useBroadcastStore.getState().clearProgram()
      useSettingsStore.setState({ autoTake: true })
      handleReadingAdvance(advance(16))
      wait(500)
      handleReadingAdvance(advance(17))
    })

    it("airs the held verse when nothing else was cued", () => {
      expect(onAir()).toBe("John 3:16")
      wait(5000)
      expect(onAir()).toBe("John 3:17")
    })

    it("does not air a schedule item the operator cued while the verse waited", () => {
      useScheduleStore.getState().addSong(hymn)
      scheduleActions.selectItem(useScheduleStore.getState().items[0].id)
      wait(5000)
      expect(onAir()).toBe("John 3:16")
      expect(useScheduleStore.getState().cuedItem?.kind).toBe("song")
    })

    it("does not air a song the operator cued while the verse waited", () => {
      scheduleActions.cueSong(hymn, 0)
      wait(5000)
      expect(onAir()).toBe("John 3:16")
    })

    it("offers a verse on its card while a song is on screen", () => {
      useScheduleStore.getState().addSong(hymn)
      scheduleActions.selectItem(useScheduleStore.getState().items[0].id)
      scheduleActions.commitLive()
      const song = onAir()
      expect(useScheduleStore.getState().liveItem?.kind).toBe("song")

      handleReadingAdvance(advance(18))
      wait(5000)
      expect(onAir()).toBe(song)
      expect(heardTitles()).toEqual(["John 3:18"])
    })

    it("airs a verse of a passage named while the song was still up", async () => {
      const stop = startDetectionEvents()
      const show = () => {
        scheduleActions.selectItem(useScheduleStore.getState().items[0].id)
        scheduleActions.commitLive()
        wait(5000)
      }
      useScheduleStore.getState().addSong(hymn)
      show()
      const song = onAir()
      // "Turn to John 3" only opens a card, and the reading starts from there.
      const named = handleDetections([{ ...detection(1), is_chapter_only: true }])
      pending.get(1)!(verse(1))
      await named
      expect(onAir()).toBe(song)
      handleReadingAdvance(advance(18))
      expect(onAir()).toBe("John 3:18")

      // The same song again, after the reading: its verses are its own.
      show()
      handleReadingAdvance(advance(19))
      wait(5000)
      expect(onAir()).toBe(song)
      stop()
    })

    describe("a verse said with no chapter", () => {
      let stop = () => {}
      beforeEach(async () => {
        wait(5000)
        stop = startDetectionEvents()
        await transcription.start()
        useScheduleStore.getState().addSong(hymn)
      })
      afterEach(() => stop())

      const send = (event: string, data: unknown) =>
        handlers.get(event)!({ payload: { session: transcription.session(), data } })

      /** What Rust sends for a verse: the verse itself, then reading mode moving to it. */
      async function hear(n: number, more: Partial<DetectionResult> = {}) {
        send("verse_detections", [{ ...detection(n), ...more }])
        if (!more.is_chapter_only) send("reading_mode_verse", advance(n))
        pending.get(n)!(verse(n))
        await vi.advanceTimersByTimeAsync(0)
        wait(5000)
      }
      const verseTwo = () => hear(2, { from_memory: true })
      const showSong = () => {
        scheduleActions.takeItem(useScheduleStore.getState().items[0]!.id)
        expect(onAir()).toMatch(/^Praise to the Lord/)
      }

      it("opens a card over a song the operator showed since, and leaves the room alone", async () => {
        await hear(20)
        expect(onAir()).toBe("John 3:20")
        showSong()
        const rows = useScheduleStore.getState().items

        await verseTwo()
        expect(onAir()).toMatch(/^Praise to the Lord/)
        expect(heardTitles()).toContain("John 3:2")
        expect(useScheduleStore.getState().items).toEqual(rows)
      })

      it("opens a card over a song put back up after the passage", async () => {
        showSong()
        await hear(20)
        expect(onAir()).toBe("John 3:20")
        showSong()

        await verseTwo()
        expect(onAir()).toMatch(/^Praise to the Lord/)
      })

      it("airs while the passage is still on screen", async () => {
        await hear(20)
        await verseTwo()
        expect(onAir()).toBe("John 3:2")
      })

      it("airs over a song that was already up when the passage was named", async () => {
        showSong()
        await hear(1, { is_chapter_only: true })
        expect(onAir()).toMatch(/^Praise to the Lord/)
        await verseTwo()
        expect(onAir()).toBe("John 3:2")
      })

      it("airs over any song when the reference is said in full", async () => {
        await hear(20)
        showSong()
        await hear(2)
        expect(onAir()).toBe("John 3:2")
      })
    })

    it("does not air the held verse over a song the operator showed", () => {
      useScheduleStore.getState().addSong(hymn)
      scheduleActions.selectItem(useScheduleStore.getState().items[0].id)
      scheduleActions.commitLive()
      const song = onAir()
      wait(5000)
      expect(onAir()).toBe(song)
    })

    it("does not air the held verse after the screens were blanked and restored", () => {
      useBroadcastStore.getState().toggleBlack()
      useBroadcastStore.getState().toggleBlack()
      expect(onAir()).toBe("John 3:16")
      wait(5000)
      expect(onAir()).toBe("John 3:16")
    })

    it("does not air the held verse over a build slide the operator steps with Next", () => {
      const bullet = {
        id: "bullet",
        type: "shape",
        shape: "rect",
        fill: "#fff",
        stroke: "#000",
        strokeWidth: 0,
        radius: 0,
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        rotation: 0,
        opacity: 1,
        zIndex: 1,
        animation: { type: "fade", durationMs: 300, delayMs: 0, trigger: "click" },
      } as const
      const slide: Slide = {
        id: "points",
        background: { type: "solid", color: "#000" },
        elements: [bullet],
      }
      // 16 is live. The operator takes a build slide, which drops the held 17.
      useBroadcastStore
        .getState()
        .setProgram({ reference: "Three points", segments: [] }, null, slide)
      // Reading mode moves on inside the cooldown, so 18 waits.
      handleReadingAdvance(advance(18))
      const stopKeys = startKeymap()
      try {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }))
      } finally {
        stopKeys()
      }
      expect(useBroadcastStore.getState().programBuildStep).toBe(1)
      wait(5000)
      expect(onAir()).toBe("Three points")
      expect(useBroadcastStore.getState().programSlide).toBe(slide)
    })

    it("does not air the held verse after Preview was changed and put back", () => {
      const staged = useBroadcastStore.getState().preview
      useBroadcastStore.getState().setPreview(null)
      useBroadcastStore.setState({ preview: staged })
      wait(5000)
      expect(onAir()).toBe("John 3:16")
    })

    it("does not air Preview after the operator cleared it", () => {
      useBroadcastStore.getState().setPreview(null)
      wait(5000)
      expect(onAir()).toBe("John 3:16")
    })
  })

  it("drops the waiting verse when listening stops", async () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    await transcription.stop()
    wait(5000)

    expect(live).toEqual([16])
  })

  it("drops the waiting verse when hands-off mode is turned off", () => {
    const live = takes()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    wait(500)
    handleReadingAdvance(advance(17))
    useSettingsStore.setState({ autoTake: false })
    wait(5000)

    expect(live).toEqual([16])
  })

  it("starts the cooldown for a direct hit that comes right after", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true })
    handleReadingAdvance(advance(16))
    now += 1000
    const done = handleDetections([detection(20)])
    pending.get(20)!(verse(20))
    await done

    expect(take).toHaveBeenCalledTimes(1)
    expect(heardTitles()).toEqual(["John 3:20"])
  })

  it("leaves Live alone when hands-off mode is off", () => {
    const take = spyShows()
    handleReadingAdvance(advance(16))
    expect(take).not.toHaveBeenCalled()
    // Outside hands-off mode the verse waits on the heard card (P4's rule),
    // so it never replaces what the operator cued in Preview.
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(heardTitles()).toEqual(["John 3:16"])
  })
})

describe("heard passages and chapters", () => {
  const words = (book: number, name: string, chapter: number, n: number): Verse => ({
    id: n,
    translation_id: 1,
    book_number: book,
    book_name: name,
    book_abbreviation: "",
    chapter,
    verse: n,
    text: `${name} ${chapter}:${n} words`,
  })
  /** Put a chapter of `count` verses where get_chapter finds it. */
  const chapterOf = (book: number, name: string, chapter: number, count: number) =>
    chapters.set(
      `${book}:${chapter}`,
      Array.from({ length: count }, (_, i) => words(book, name, chapter, i + 1)),
    )
  const hit = (
    book: number,
    name: string,
    chapter: number,
    verse: number,
    extra: Partial<DetectionResult> = {},
  ): DetectionResult => ({
    ...detection(verse),
    verse_ref: `${name} ${chapter}:${verse}`,
    book_name: name,
    book_number: book,
    chapter,
    ...extra,
  })
  const romans = (start: number, end?: number) =>
    hit(
      45,
      "Romans",
      8,
      start,
      end ? { verse_ref: `Romans 8:${start}–${end}`, verse_end: end } : {},
    )
  const psalm = (extra: Partial<DetectionResult> = {}) =>
    hit(19, "Psalms", 23, 1, {
      verse_ref: "Psalms 23",
      is_chapter_only: true,
      auto_queued: false,
      ...extra,
    })

  /** Hear a batch, answering every single-verse lookup from the chapters. */
  async function hear(...batch: DetectionResult[]) {
    const done = handleDetections(batch)
    await Promise.resolve()
    await Promise.resolve()
    for (const d of batch) {
      const found = chapters.get(`${d.book_number}:${d.chapter}`)?.find((v) => v.verse === d.verse)
      pending.get(d.verse)?.(found ?? null)
    }
    await done
  }

  const scripture = () =>
    useScheduleStore
      .getState()
      .items.flatMap((i) => (i.kind === "scripture" ? [i] : []))
      .map((i) => ({ reference: i.reference, verses: i.verses.map((v) => v.verse) }))

  beforeEach(() => {
    chapterOf(45, "Romans", 8, 39)
    chapterOf(19, "Psalms", 23, 6)
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0, liveItem: null })
    useBroadcastStore.setState({ preview: null, previewMedia: null, previewSlide: null })
  })

  it("titles a range with the passage and quotes its first verse", async () => {
    await hear(romans(1, 11))
    expect(island.get().heard).toMatchObject([
      { title: "Romans 8:1–11", text: "Romans 8:1 words", maybe: false },
    ])
  })

  it("stops a range said past the chapter at its last verse", async () => {
    await hear(hit(19, "Psalms", 23, 4, { verse_end: 12 }))
    expect(heardTitles()).toEqual(["Psalms 23:4–6"])
  })

  it("previews and shows the whole passage from the card", async () => {
    await hear(romans(1, 11))
    const [card] = island.get().heard
    card!.preview()
    const cued = useScheduleStore.getState().cuedItem
    expect(cued?.kind === "scripture" && cued.verses.map((v) => v.verse)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ])
    expect(cued?.kind === "scripture" && cued.reference).toBe("Romans 8:1–11")
    expect(useBroadcastStore.getState().program).toBeNull()

    card!.show()
    const live = useScheduleStore.getState().liveItem
    expect(live?.kind === "scripture" && live.verses).toHaveLength(11)
    expect(useBroadcastStore.getState().program?.segments[0]?.verseNumber).toBe(1)
    // Show leaves what the operator cued in Preview.
    expect(useScheduleStore.getState().cuedItem).toBe(cued)
  })

  it("shows a sure passage in hands-off mode", async () => {
    const take = spyShows()
    const passage = vi.mocked(scheduleActions.showPassage)
    useSettingsStore.setState({ autoTake: true })
    await hear(romans(1, 11))
    expect(take).toHaveBeenCalledTimes(1)
    expect(passage.mock.calls[0]?.[0]).toHaveLength(11)
    expect(passage.mock.calls[0]?.[1]).toBe("Romans 8:1–11")
    expect(island.get().heard).toEqual([])
  })

  it("adds a sure passage to the schedule once, and finds it again by any of its verses", async () => {
    await hear(romans(1, 11))
    expect(scripture()).toEqual([
      { reference: "Romans 8:1–11", verses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    ])
    const flash = vi.spyOn(useScheduleStore.getState(), "flashItem")
    await hear(romans(1, 11))
    await hear(romans(4, 6))
    await hear(romans(9))
    expect(scripture()).toHaveLength(1)
    expect(flash).toHaveBeenCalledTimes(3)
    // A longer passage is new.
    await hear(romans(1, 15))
    expect(scripture().map((i) => i.reference)).toEqual(["Romans 8:1–11", "Romans 8:1–15"])
  })

  it("points out a scheduled passage heard again, and leaves the row the operator picked", async () => {
    await hear(romans(1, 11))
    await hear(romans(28))
    const [first, second] = useScheduleStore.getState().items
    useScheduleStore.getState().setActiveItem(second!.id)
    await hear(romans(1, 11))
    expect(useScheduleStore.getState()).toMatchObject({
      highlightedId: first!.id,
      activeItemId: second!.id,
    })
  })

  it("titles a chapter as the chapter, quotes verse 1, and works on verse 1", async () => {
    await hear(psalm())
    const [card] = island.get().heard
    expect(card).toMatchObject({ title: "Psalms 23", text: "Psalms 23:1 words" })
    card!.preview()
    const cued = useScheduleStore.getState().cuedItem
    expect(cued?.kind === "scripture" && cued.verses.map((v) => v.verse)).toEqual([1])
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(1)
    card!.show()
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^Psalms 23:1\b/)
  })

  it("calls a chapter below the threshold Maybe, and never shows a chapter on its own", async () => {
    const take = spyShows()
    useSettingsStore.setState({ autoTake: true })
    await hear(psalm({ confidence: 0.6 }))
    expect(island.get().heard[0]).toMatchObject({ title: "Psalms 23", maybe: true })
    island.reset()
    // Even sure, a chapter only says where to look, so it waits on the card.
    await hear(psalm({ auto_queued: true, confidence: 0.95 }))
    expect(island.get().heard[0]).toMatchObject({ title: "Psalms 23", maybe: false })
    expect(take).not.toHaveBeenCalled()
  })

  it("refines a chapter in the schedule with the verse heard next, not a second item", async () => {
    await hear(psalm({ auto_queued: true }))
    expect(scripture()).toEqual([{ reference: "Psalms 23", verses: [1] }])
    await hear(hit(19, "Psalms", 23, 4))
    expect(scripture()).toEqual([{ reference: "Psalms 23:4", verses: [4] }])
  })

  it("refines a chapter in the schedule with a range heard next", async () => {
    await hear(psalm({ auto_queued: true }))
    await hear(hit(19, "Psalms", 23, 1, { verse_end: 3 }))
    expect(scripture()).toEqual([{ reference: "Psalms 23:1–3", verses: [1, 2, 3] }])
  })

  it("makes verses of one chapter heard together one passage", async () => {
    chapterOf(40, "Matthew", 5, 48)
    const matthew = (n: number) => hit(40, "Matthew", 5, n)
    await hear(matthew(3), matthew(5), matthew(9))
    expect(island.get().heard).toMatchObject([
      { title: "Matthew 5:3, 5, 9", text: "Matthew 5:3 words" },
    ])
    expect(scripture()).toEqual([{ reference: "Matthew 5:3, 5, 9", verses: [3, 5, 9] }])
  })

  it("gives verses from different chapters heard together a card each, in the order said", async () => {
    chapterOf(45, "Romans", 5, 21)
    chapterOf(45, "Romans", 6, 23)
    await hear(hit(45, "Romans", 5, 8), hit(45, "Romans", 6, 23))
    expect(heardTitles()).toEqual(["Romans 5:8", "Romans 6:23"])
  })

  it("drops a chapter heard with a verse of it", async () => {
    await hear(psalm(), hit(19, "Psalms", 23, 4))
    expect(heardTitles()).toEqual(["Psalms 23:4"])
  })

  it("doesn't offer a passage the room already sees", async () => {
    putOnAir({
      ...BASE,
      id: "p1",
      kind: "scripture",
      reference: "Romans 8:1–11",
      verses: Array.from({ length: 11 }, (_, i) => words(45, "Romans", 8, i + 1)),
    })
    await hear(romans(1, 11))
    await hear(romans(2, 4))
    expect(island.get().heard).toEqual([])
    // A chapter whose verses are on screen says nothing new either.
    await hear(hit(45, "Romans", 8, 1, { verse_ref: "Romans 8", is_chapter_only: true }))
    expect(island.get().heard).toEqual([])
  })
})

describe("reading inside a passage on air", () => {
  const passage = Array.from({ length: 8 }, (_, i) => ({
    ...verse(i + 1),
    text: "word ".repeat(60),
  }))
  const read = (n: number): ReadingAdvance => ({
    book_number: 43,
    book_name: "John",
    translation_id: 1,
    chapter: 3,
    verse: n,
    verse_text: `verse ${n}`,
    reference: `John 3:${n}`,
    confidence: 0.9,
  })

  beforeEach(() => {
    useScheduleStore.setState({ cuedItem: null, cuedIndex: 0, liveItem: null })
    useBroadcastStore.getState().clearProgram()
    scheduleActions.showPassage(passage, "John 3:1–8")
  })

  const slideNow = () => useScheduleStore.getState().liveSlideIndex
  const shownVerses = () =>
    useBroadcastStore.getState().program?.segments.map((s) => s.verseNumber) ?? []

  it("steps the passage to the slide with the verse read, in hands-off mode", () => {
    useSettingsStore.setState({ autoTake: true })
    // Long verses, so the passage spans several slides.
    expect(shownVerses()).not.toContain(8)
    handleReadingAdvance(read(8))
    expect(slideNow()).toBeGreaterThan(0)
    expect(shownVerses()).toContain(8)
    const live = useScheduleStore.getState().liveItem
    expect(live?.kind === "scripture" && live.verses).toHaveLength(8)
    expect(island.get().heard).toEqual([])
  })

  it("leaves the passage alone and opens no card without hands-off mode", () => {
    handleReadingAdvance(read(8))
    expect(slideNow()).toBe(0)
    expect(island.get().heard).toEqual([])
  })

  it.each([true, false])(
    "adds none of its verses to Heard today as they are read, hands-off %s",
    (autoTake) => {
      useSettingsStore.setState({ autoTake })
      for (const v of passage) handleReadingAdvance(read(v.verse))
      expect(useDetectionStore.getState().detections).toEqual([])
    },
  )

  it("treats a verse outside the passage as before", () => {
    handleReadingAdvance(read(12))
    expect(heardTitles()).toEqual(["John 3:12"])
  })
})

describe("handleSongDetections", () => {
  const song = (extra: Partial<SongDetectionResult>): SongDetectionResult => ({
    hymnalSlug: "sda",
    songId: 250,
    number: 250,
    title: "Amazing Grace",
    collection: "SDA Hymnal",
    confidence: 0.95,
    source: "hymn-number",
    autoQueued: true,
    transcriptSnippet: "hymn 250",
    ...extra,
  })

  it("offers a hymn number as Hymn 250 with the title over the first line", async () => {
    await handleSongDetections([song({})])
    const [h] = island.get().heard
    expect(h).toMatchObject({
      title: "Hymn 250",
      tag: "SDA Hymnal",
      text: "Amazing Grace\nAmazing grace",
      maybe: false,
    })
  })

  it("points out a scheduled hymn heard again, and leaves the row the operator picked", async () => {
    await handleSongDetections([song({})])
    const [hymn] = useScheduleStore.getState().items
    expect(hymn?.kind).toBe("song")
    useScheduleStore.getState().setActiveItem("announcements")
    await handleSongDetections([song({})])
    expect(useScheduleStore.getState()).toMatchObject({
      highlightedId: hymn!.id,
      activeItemId: "announcements",
    })
  })

  it("says a hymn was heard when its words can't be read, or are gone", async () => {
    for (const answer of [
      () => Promise.reject(new Error("db locked")),
      () => Promise.resolve(null),
    ]) {
      island.clearNotice("heard-load")
      songAnswer = answer
      await handleSongDetections([song({})])
      expect(island.get().heard).toEqual([])
      expect(island.get().notice).toMatchObject({
        tone: "warn",
        title: "Heard Hymn 250, but couldn't open it",
      })
    }
  })

  it("says nothing about a hymn it was unsure of, or one that is on screen already", async () => {
    songAnswer = () => Promise.reject(new Error("db locked"))
    await handleSongDetections([song({ confidence: 0.5, autoQueued: false })])
    expect(island.get().notice).toBeNull()

    putOnAir({
      ...BASE,
      id: "h1",
      kind: "song",
      songId: 250,
      hymnalSlug: "sda",
      title: "Amazing Grace",
      number: 250,
      sections: [],
    } as unknown as ScheduleItem)
    await handleSongDetections([song({})])
    expect(island.get().notice).toBeNull()
  })

  it("drops a song whose listening stopped while its words were looked up", async () => {
    let answer!: (s: Song | null) => void
    songAnswer = () => new Promise((resolve) => (answer = resolve))
    const late = handleSongDetections([song({})])
    await transcription.stop()
    answer({
      id: 250,
      title: "Amazing Grace",
      number: 250,
      sections: [{ position: 0, label: "Verse 1", kind: "verse", text: "Amazing grace" }],
    } as unknown as Song)
    await late

    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("keeps a song heard in setup's Try it off the island and out of the saved schedule", async () => {
    useSettingsStore.setState({ setupDone: false })
    await handleSongDetections([song({})])
    expect(island.get().heard).toEqual([])
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("marks a title it is unsure of as Maybe, quoting its first lines", async () => {
    await handleSongDetections([song({ number: null, autoQueued: false, confidence: 0.7 })])
    expect(island.get().heard[0]).toMatchObject({
      title: "Amazing Grace",
      text: "Amazing grace\nhow sweet",
      maybe: true,
    })
  })

  it("opens no card for a title only sounded like, and keeps the one that was said", async () => {
    const similar = song({ source: "similar", confidence: 0.6, autoQueued: false })
    await handleSongDetections([similar])
    expect(island.get().heard).toEqual([])
    await handleSongDetections([
      similar,
      song({ hymnalSlug: "popular", source: "title", confidence: 0.6, autoQueued: false }),
    ])
    expect(island.get().heard.map((h) => h.key)).toEqual(["song:popular:250"])
  })

  it("says Maybe for an unsure song even when the backend queued it, and not for a sure one it held back", async () => {
    await handleSongDetections([song({ autoQueued: false, confidence: 0.95 })])
    expect(island.get().heard[0]?.maybe).toBe(false)
    island.reset()
    await handleSongDetections([song({ autoQueued: true, confidence: 0.6 })])
    expect(island.get().heard[0]?.maybe).toBe(true)
  })

  it("doesn't offer the song Program already shows", async () => {
    putOnAir({
      ...BASE,
      id: "h1",
      kind: "song",
      songId: 250,
      hymnalSlug: "sda",
      number: 250,
      title: "Amazing Grace",
      sections: [],
    })
    await handleSongDetections([song({})])
    expect(island.get().heard).toEqual([])
    await handleSongDetections([song({ hymnalSlug: "popular" })])
    expect(heardTitles()).toEqual(["Hymn 250"])
  })

  it("drops a batch whose transcription stopped while its verse was looked up", async () => {
    const late = handleDetections([detection(16)])
    await transcription.stop()
    pending.get(16)!(verse(16))
    await late

    expect(island.get().heard).toEqual([])
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("puts a heard verse in Preview from its card without taking it", async () => {
    const batch = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await batch
    // An earlier test's Preview would hide whether the card put this one there.
    useBroadcastStore.setState({ preview: null })
    expect(useBibleStore.getState().selectedVerse).toBeNull()

    island.get().heard[0]!.preview()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(useBroadcastStore.getState().preview?.reference).toMatch(/^John 3:16\b/)
    expect(useBroadcastStore.getState().program).toBeNull()
  })
})

describe("reading mode", () => {
  const advance = (verse: number, translation_id = 1) => ({
    translation_id,
    book_number: 43,
    book_name: "John",
    chapter: 3,
    verse,
    verse_text: `verse ${verse}`,
  })

  async function readOn(verse: number, translationId?: number) {
    const stop = startDetectionEvents()
    await transcription.start()
    handlers.get("reading_mode_verse")!({
      payload: { session: transcription.session(), data: advance(verse, translationId) },
    })
    stop()
  }

  it("labels the next verse with the translation its chapter was read in, on the card and on air", async () => {
    const translation = (id: number, abbreviation: string) => ({
      id,
      abbreviation,
      title: abbreviation,
      language: "en",
      is_copyrighted: false,
      is_downloaded: true,
      built_in: true,
    })
    useBibleStore.setState({
      translations: [translation(1, "KJV"), translation(3, "NIV")],
      // The operator switched to NIV after reading mode loaded John 3 in KJV.
      activeTranslationId: 3,
    })
    await readOn(17, 1)

    expect(island.get().heard[0]?.tag).toBe("KJV")
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + SETTLE_MS)
    // The real Take: Program shows the KJV words, labelled KJV.
    expect(island.showHeard()).toBe(true)
    const program = useBroadcastStore.getState().program
    expect(program?.segments[0]?.text).toBe("verse 17")
    expect(program?.reference).toBe("John 3:17 (KJV)")
  })

  it("offers the next verse on the heard card and leaves Preview to the operator", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse")
    const take = spyShows()
    await readOn(17)

    expect(cue).not.toHaveBeenCalled()
    expect(take).not.toHaveBeenCalled()
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(heardTitles()).toEqual(["John 3:17"])

    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    // Show puts it on screen and leaves Preview as it was.
    expect(cue).not.toHaveBeenCalled()
    expect(take).toHaveBeenCalledTimes(1)
  })

  const listed = () => useDetectionStore.getState().detections.map((d) => d.verse_ref)

  it("lists a verse named by its number in Heard today, once, so Alt+Enter shows it after its card has gone", async () => {
    await readOn(2)
    await readOn(17)
    await readOn(2)
    expect(listed()).toEqual(["John 3:2", "John 3:17"])

    island.reset()
    now += SETTLE_MS
    expect(showTopHeard()).toBe(true)
    pending.get(2)!(verse(2))
    await vi.waitFor(() =>
      expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:2\b/),
    )
  })

  it("lists the verse hands-off mode shows, marked as shown", async () => {
    useSettingsStore.setState({ autoTake: true })
    const stop = startHeardShown()
    await readOn(17)
    stop()
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:17\b/)
    expect(listed()).toEqual(["John 3:17"])
    expect(useDetectionStore.getState().shownAt["John 3:17"]).toBeDefined()
  })

  it("takes the next verse live in hands-off mode", async () => {
    useSettingsStore.setState({ autoTake: true })
    const take = spyShows()
    await readOn(17)

    expect(take).toHaveBeenCalledTimes(1)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(17)
    expect(island.get().heard).toEqual([])
  })
  it("leaves the next verse to the operator during setup's Try it, even in hands-off mode", async () => {
    useSettingsStore.setState({ autoTake: true, setupDone: false })
    const take = spyShows()
    await readOn(17)

    expect(take).not.toHaveBeenCalled()
    expect(island.get().heard).toEqual([])
    expect(listed()).toEqual([])
  })
})

describe("Blank and automatic showing", () => {
  const program = () => useBroadcastStore.getState()
  const onAir = () => program().program?.reference.replace(/ \(.*\)$/, "") ?? null
  const blank = () => program().toggleBlack()

  const hymn: SongDetectionResult = {
    hymnalSlug: "sda",
    songId: 250,
    number: 250,
    title: "Amazing Grace",
    collection: "SDA Hymnal",
    confidence: 0.95,
    source: "hymn-number",
    autoQueued: true,
    transcriptSnippet: "hymn 250",
  }
  const advance = (n: number): ReadingAdvance => ({
    book_number: 43,
    book_name: "John",
    translation_id: 1,
    chapter: 3,
    verse: n,
    verse_text: `verse ${n}`,
    reference: `John 3:${n}`,
    confidence: 0.9,
  })

  /** Start a verse lookup. The returned function answers it. */
  function lookUp(n: number) {
    const done = handleDetections([detection(n)])
    return async () => {
      pending.get(n)!(verse(n))
      await done
    }
  }
  const hear = (n: number) => lookUp(n)()

  function hearPassage(from: number, to: number) {
    chapters.set("43:3", [verse(from), verse(from + 1), verse(to)])
    return handleDetections([
      { ...detection(from), verse_ref: `John 3:${from}–${to}`, verse_end: to },
    ])
  }

  /** Each kind of sure hit Hark can show by itself, and its card's title. */
  const HITS = [
    ["verse", "John 3:17", () => hear(17)],
    ["passage", "John 3:17–19", () => hearPassage(17, 19)],
    ["hymn", "Hymn 250", () => handleSongDetections([hymn])],
    ["reading", "John 3:17", async () => handleReadingAdvance(advance(17))],
  ] as const

  const wait = (ms: number) => {
    now += ms
    vi.advanceTimersByTime(ms)
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    useBibleStore.setState({ activeTranslationId: 1 })
    scheduleActions.clearCue()
    program().clearProgram()
    useSettingsStore.setState({ autoTake: true })
    await hear(16)
    expect(onAir()).toBe("John 3:16")
    wait(COOLDOWN_MS)
  })
  afterEach(() => {
    vi.clearAllTimers()
    program().clearProgram()
    scheduleActions.clearCue()
  })

  it.each(HITS)("offers a sure %s on the card while blank", async (_kind, title, arrive) => {
    scheduleActions.cueVerse(verse(40), "John 3:40")
    const { preview } = program()
    blank()
    await arrive()
    wait(2 * COOLDOWN_MS)

    expect(isOnAir(program())).toBe(false)
    expect(heardTitles()).toEqual([title])
    expect(program().preview).toBe(preview)
    blank()
    expect(onAir()).toBe("John 3:16")
  })

  it.each(HITS)(
    "offers a sure %s on the card while the words are cleared",
    async (_kind, title, arrive) => {
      program().toggleClear()
      await arrive()
      wait(2 * COOLDOWN_MS)

      expect(program().cover).toBe("clear")
      expect(onAir()).toBe("John 3:16")
      expect(heardTitles()).toEqual([title])
      program().toggleClear()
      expect(onAir()).toBe("John 3:16")
    },
  )

  it.each(HITS)("shows a sure %s by itself when not blank", async (_kind, _title, arrive) => {
    await arrive()
    expect(isOnAir(program())).toBe(true)
    expect(onAir()).not.toBe("John 3:16")
    expect(heardTitles()).toEqual([])
  })

  it("stays blank when a verse looked up before Blank comes back", async () => {
    const answer = lookUp(17)
    blank()
    await answer()

    expect(isOnAir(program())).toBe(false)
    expect(heardTitles()).toEqual(["John 3:17"])
    blank()
    expect(onAir()).toBe("John 3:16")
  })

  it.each([
    ["Blank, then restore", () => (blank(), blank()), "John 3:16"],
    ["another verse shown by hand", () => bibleActions.showVerse(verse(40)), "John 3:40"],
    ["Clear", () => program().clearProgram(), null],
  ])("leaves the screen alone when a lookup is overtaken by %s", async (_what, act, shown) => {
    const answer = lookUp(17)
    act()
    await answer()
    expect(onAir()).toBe(shown)
    expect(heardTitles()).toEqual(["John 3:17"])
  })

  it("leaves the screen alone when a hymn lookup is overtaken by Blank, then restore", async () => {
    const done = handleSongDetections([hymn])
    blank()
    blank()
    await done
    expect(onAir()).toBe("John 3:16")
    expect(heardTitles()).toEqual(["Hymn 250"])
  })

  it("keeps a verse heard while blank off the screen when Blank ends before its lookup", async () => {
    blank()
    const answer = lookUp(17)
    blank()
    await answer()
    expect(onAir()).toBe("John 3:16")
    expect(heardTitles()).toEqual(["John 3:17"])
  })

  it("does not undo Blank for a held countdown, picture or slide", async () => {
    const slide: Slide = {
      id: "points",
      background: { type: "solid", color: "#000" },
      elements: [],
    }
    const countdown = { endsAtEpochMs: now + 600_000, message: "", onZero: "hold" } as const
    const picture: MediaItem = {
      id: "m1",
      kind: "image",
      src: "a.png",
      path: "/a.png",
      name: "a",
      fit: "cover",
      loop: false,
      mute: true,
    }
    const holds = [
      () => program().startCountdown(countdown),
      () => program().setProgram(null, picture),
      () => program().setProgram(null, null, slide),
    ]
    for (const hold of holds) {
      hold()
      const { programCountdown, programMedia, programSlide } = program()
      blank()
      await hear(17)
      wait(COOLDOWN_MS)
      expect(isOnAir(program())).toBe(false)
      blank()
      expect(program()).toMatchObject({ programCountdown, programMedia, programSlide })
    }
  })

  it.each(HITS)("blocks a new %s after Blank on an empty screen", async (_kind, title, arrive) => {
    program().clearProgram()
    blank()
    await arrive()
    wait(2 * COOLDOWN_MS)
    expect(isOnAir(program())).toBe(false)
    expect(heardTitles()).toEqual([title])

    blank()
    expect(isHeld(program())).toBe(false)
    await hear(18)
    expect(onAir()).toBe("John 3:18")
  })

  it("stays blank when a countdown stops behind Blank", async () => {
    program().startCountdown({ endsAtEpochMs: now + 5000, message: "", onZero: "black" })
    blank()
    program().stopCountdown()
    await hear(17)
    expect(isOnAir(program())).toBe(false)
    blank()
    expect(isOnAir(program())).toBe(false)
    await hear(18)
    expect(onAir()).toBe("John 3:18")
  })

  it("drops a verse waiting out the cooldown when Blank is pressed on an empty screen", () => {
    handleReadingAdvance(advance(17))
    program().clearProgram()
    handleReadingAdvance(advance(18))
    blank()
    wait(2 * COOLDOWN_MS)
    expect(isOnAir(program())).toBe(false)
  })

  it("lets Show instead replace what Blank holds, then shows by itself again", async () => {
    blank()
    await hear(17)
    now += SETTLE_MS
    expect(island.showHeard()).toBe(true)
    expect(onAir()).toBe("John 3:17")
    expect(isHeld(program())).toBe(false)

    // Neither the hit that waited nor the Show by hand started a cooldown.
    await hear(18)
    expect(onAir()).toBe("John 3:18")
  })

  it("keeps the cooldown from the last automatic take across Blank and Show instead", async () => {
    await hear(17)
    now += 500
    blank()
    await hear(18)
    now += SETTLE_MS
    expect(island.showHeard()).toBe(true)
    await hear(19)
    expect(onAir()).toBe("John 3:18")

    now += COOLDOWN_MS
    await hear(20)
    expect(onAir()).toBe("John 3:20")
  })
})

describe("detection events", () => {
  beforeEach(() => {
    useDetectionStore.setState({ detections: [] })
    useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
    useBibleStore.setState({ selectedVerse: null })
  })

  it("tells the operator once when a hymn is called from a hymnal Hark lacks", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    const missing = () =>
      handlers.get("song_hymnal_missing")!({
        payload: {
          session: transcription.session(),
          data: { hymnal: "Methodist Hymn Book", number: 432, lacks: "hymnal" },
        },
      })
    missing()
    expect(island.get().notice).toMatchObject({
      tone: "info",
      title: "Heard Methodist Hymn Book 432",
      detail: "That hymnal isn't in Hark. Search Songs by its title.",
    })
    expect(island.get().heard).toEqual([])

    // The same call heard again, say as the number is repeated, is not told twice.
    island.reset()
    missing()
    expect(island.get().notice).toBeNull()

    // A new session may tell it again.
    await transcription.stop()
    await transcription.start()
    missing()
    expect(island.get().notice?.title).toBe("Heard Methodist Hymn Book 432")
    stop()
  })

  it("says which hymnal to add when a code is called that Hark lacks", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    const said = (code: string) =>
      handlers.get("song_hymnal_missing")!({
        payload: {
          session: transcription.session(),
          data: { hymnal: "SDA Hymnal (Twi)", number: null, code, lacks: "hymnal" },
        },
      })
    said("N31")
    expect(island.get().notice).toMatchObject({
      tone: "info",
      title: "Heard N31 from the SDA Hymnal (Twi)",
      detail: "Add the SDA Hymnal (Twi) with Manage hymnals in Library > Songs.",
    })
    // Each code is told once, and another code is told on its own.
    island.reset()
    said("N31")
    expect(island.get().notice).toBeNull()
    said("NG3")
    expect(island.get().notice?.title).toBe("Heard NG3 from the SDA Hymnal (Twi)")
    stop()
  })

  it("says where to turn a hymnal on when it is installed but turned off", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    const said = (data: object) =>
      handlers.get("song_hymnal_missing")!({ payload: { session: transcription.session(), data } })
    said({ hymnal: "Popular Hymns", number: 12, code: null, lacks: "off" })
    expect(island.get().notice).toMatchObject({
      tone: "info",
      title: "Heard Popular Hymns 12",
      detail: "Popular Hymns is turned off. Turn it on in Manage hymnals in Library > Songs.",
    })
    island.reset()
    said({ hymnal: "SDA Hymnal (Twi)", number: null, code: "N31", lacks: "off" })
    expect(island.get().notice).toMatchObject({
      title: "Heard N31 from the SDA Hymnal (Twi)",
      detail: "SDA Hymnal (Twi) is turned off. Turn it on in Manage hymnals in Library > Songs.",
    })
    // Told as missing earlier, a hymnal added but left off is told again.
    island.reset()
    said({ hymnal: "Methodist Hymn Book", number: 5, code: null, lacks: "hymnal" })
    said({ hymnal: "Methodist Hymn Book", number: 5, code: null, lacks: "off" })
    expect(island.get().notice?.detail).toContain("is turned off")
    stop()
  })

  it("says when Hark's copy of the hymnal has no such hymn", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    const said = (data: object) =>
      handlers.get("song_hymnal_missing")!({ payload: { session: transcription.session(), data } })
    said({ hymnal: "SDA Hymnal", number: 215, code: null, lacks: "song" })
    expect(island.get().notice).toMatchObject({
      tone: "info",
      title: "Heard SDA Hymnal 215",
      detail: "Hark's copy has no 215. Search Songs by its title.",
    })
    said({ hymnal: "SDA Hymnal (Twi)", number: null, code: "N47", lacks: "song" })
    expect(island.get().notice).toMatchObject({
      title: "Heard N47 from the SDA Hymnal (Twi)",
      detail: "Hark's copy has no N47. Search Songs by its title.",
    })
    stop()
  })

  it.each([
    ["songs_unread", "Couldn't read the songs"],
    ["quotes_unread", "Couldn't look up a quoted verse"],
    ["bible_unread", "Couldn't read the Bible"],
  ])("warns once a session on %s", async (event, title) => {
    const stop = startDetectionEvents()
    await transcription.start()
    const unread = () =>
      handlers.get(event)!({ payload: { session: transcription.session(), data: null } })
    unread()
    expect(island.get().notice).toMatchObject({ tone: "warn", title })
    island.reset()
    unread()
    expect(island.get().notice).toBeNull()

    await transcription.stop()
    await transcription.start()
    unread()
    expect(island.get().notice?.title).toBe(title)
    stop()
  })

  it("keeps a missing hymnal off the island during setup's Try it", async () => {
    useSettingsStore.setState({ setupDone: false })
    const stop = startDetectionEvents()
    await transcription.start()
    handlers.get("song_hymnal_missing")!({
      payload: {
        session: transcription.session(),
        data: { hymnal: "Sacred Songs and Solos", number: 9, lacks: "hymnal" },
      },
    })
    stop()
    expect(island.get().notice).toBeNull()
  })

  it("acts on a detection from the running transcription", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    handlers.get("verse_detections")!({
      payload: { session: transcription.session(), data: [detection(16)] },
    })
    stop()

    expect(useDetectionStore.getState().detections).toHaveLength(1)
    expect(pending.has(16)).toBe(true)
  })

  it("drops a detection the webview delivers after transcription stopped", async () => {
    const stop = startDetectionEvents()
    await transcription.start()
    const heardIn = transcription.session()
    await transcription.stop()
    handlers.get("verse_detections")!({ payload: { session: heardIn, data: [detection(16)] } })
    handlers.get("reading_mode_verse")!({
      payload: {
        session: heardIn,
        data: {
          translation_id: 1,
          book_number: 43,
          book_name: "John",
          chapter: 3,
          verse: 17,
          verse_text: "",
        },
      },
    })
    stop()

    expect(useDetectionStore.getState().detections).toEqual([])
    expect(pending.size).toBe(0)
    expect(useBibleStore.getState().selectedVerse).toBeNull()
  })
})
