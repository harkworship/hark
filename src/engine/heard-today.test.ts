import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"

const invoke = vi.hoisted(() => vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>())
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { bibleActions } from "@/search/bible"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions } from "@/stores/schedule-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { forgetChapters } from "@/lib/chapters"
import { useScheduleStore } from "@/stores/schedule-store"
import {
  addHeardVerse,
  heardEntries,
  heardShows,
  markPracticeHeard,
  showHeardVerse,
  showTopHeard,
} from "./heard-today"
import { HEARD_MS, SETTLE_MS } from "./island"
import { notify } from "./notify"

function verse(ref: string, text = "For God so loved the world"): DetectionResult {
  return {
    verse_ref: ref,
    verse_text: text,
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
}

function song(id: number): SongDetectionResult {
  return {
    hymnalSlug: "sda",
    songId: id,
    number: id,
    title: "Amazing Grace",
    collection: "SDA Hymnal",
    confidence: 0.9,
    source: "hymn-number",
    autoQueued: false,
    transcriptSnippet: "",
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

const FULL: Verse = {
  id: 9,
  translation_id: 1,
  book_number: 43,
  book_name: "John",
  book_abbreviation: "John",
  chapter: 3,
  verse: 16,
  text: "For God so loved the world, that he gave his only begotten Son",
}

describe("heardEntries", () => {
  it("lists verses and songs together, newest heard first", () => {
    const entries = heardEntries(
      [verse("John 3:16"), verse("Romans 8:28")],
      { "John 3:16": 300, "Romans 8:28": 100 },
      [song(108)],
      { "sda:108": 200 },
    )
    expect(entries.map((e) => e.key)).toEqual(["v:John 3:16", "s:sda:108", "v:Romans 8:28"])
  })

  it("keeps the stores' order for rows heard at the same time", () => {
    const entries = heardEntries(
      [verse("John 3:16"), verse("John 3:17")],
      { "John 3:16": 100, "John 3:17": 100 },
      [],
      {},
    )
    expect(entries.map((e) => e.key)).toEqual(["v:John 3:16", "v:John 3:17"])
  })

  const guess = (ref: string, confidence = 0.6): DetectionResult => ({
    ...verse(ref),
    source: "vector",
    confidence,
  })
  const order = (verseAt: Record<string, number>, songAt: number, ...guesses: string[]) =>
    heardEntries(
      Object.keys(verseAt).map((ref) => (guesses.includes(ref) ? guess(ref) : verse(ref))),
      verseAt,
      [song(14)],
      { "sda:14": songAt },
    ).map((e) => e.key)

  it("keeps a guess under what was heard for sure just before it", () => {
    expect(order({ "Hebrews 4:16": 1_800 }, 1_000, "Hebrews 4:16")).toEqual([
      "s:sda:14",
      "v:Hebrews 4:16",
    ])
  })

  it("doesn't take a verse for a guess when its meaning was a sure match", () => {
    // The detector never gives a sure match less than 0.8.
    const sure = guess("Hebrews 4:16", 0.8)
    const entries = heardEntries([sure], { "Hebrews 4:16": 1_800 }, [song(14)], { "sda:14": 1_000 })
    expect(entries.map((e) => e.key)).toEqual(["v:Hebrews 4:16", "s:sda:14"])
  })

  it("keeps two guesses under the sure one newest first, over what came before it", () => {
    const at = { "Hebrews 4:16": 9_000, "John 15:14": 3_000, "Romans 8:28": 500 }
    expect(order(at, 1_000, "Hebrews 4:16", "John 15:14")).toEqual([
      "s:sda:14",
      "v:Hebrews 4:16",
      "v:John 15:14",
      "v:Romans 8:28",
    ])
  })

  it("puts a guess on top once the sure one before it is old", () => {
    const at = { "Hebrews 4:16": 1_000 + HEARD_MS }
    expect(order(at, 1_000, "Hebrews 4:16")).toEqual(["v:Hebrews 4:16", "s:sda:14"])
  })

  it("keeps a song that is only a guess under the verse named with it", () => {
    const maybe = { ...song(14), confidence: 0.7, source: "title" as const }
    const entries = heardEntries([verse("John 3:16")], { "John 3:16": 100 }, [maybe], {
      "sda:14": 100,
    })
    expect(entries.map((e) => e.key)).toEqual(["v:John 3:16", "s:sda:14"])
  })
})

describe("showTopHeard", () => {
  let showVerse: ReturnType<typeof vi.spyOn>
  let showSong: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    invoke.mockReset()
    showVerse = vi.spyOn(bibleActions, "showVerse").mockImplementation(() => {})
    showSong = vi.spyOn(scheduleActions, "showSong").mockImplementation(() => {})
    useDetectionStore.getState().clearDetections()
    useSongDetectionStore.getState().clearSongDetections()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
    useDetectionStore.getState().clearDetections()
    useSongDetectionStore.getState().clearSongDetections()
  })

  it("shows nothing when nothing has been heard, and says so", () => {
    const info = vi.spyOn(notify, "info").mockImplementation(() => {})
    expect(showTopHeard()).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith("Nothing heard yet", expect.anything())
  })

  it("waits until the top row has been there long enough to be seen", async () => {
    const full: Verse = {
      id: 9,
      translation_id: 1,
      book_number: 43,
      book_name: "John",
      book_abbreviation: "John",
      chapter: 3,
      verse: 16,
      text: "For God so loved the world, that he gave his only begotten Son",
    }
    invoke.mockResolvedValue(full)
    useDetectionStore.getState().addDetections([verse("John 3:16", "For God")])

    const info = vi.spyOn(notify, "info").mockImplementation(() => {})
    expect(showTopHeard()).toBe(false)
    expect(info).toHaveBeenCalledWith("Something new was just heard", expect.anything())
    vi.setSystemTime(Date.now() + SETTLE_MS)
    // Pressed before the row had been there that long, and handled only now.
    vi.stubGlobal("event", { timeStamp: performance.now() - 100 })
    expect(showTopHeard()).toBe(false)
    vi.unstubAllGlobals()
    expect(showTopHeard()).toBe(true)
    await flush()
    expect(invoke).toHaveBeenCalledWith("get_verse", expect.objectContaining({ verse: 16 }))
    expect(showVerse).toHaveBeenCalledWith(full)
    expect(showSong).not.toHaveBeenCalled()
  })

  it("keeps the screen and says so when the full verse cannot be loaded", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    invoke.mockRejectedValue(new Error("no database"))
    useDetectionStore.getState().addDetections([verse("John 3:16", "For God")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("Couldn't load John 3:16", expect.anything())
  })

  it("keeps the screen when the translation has no such verse", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    invoke.mockResolvedValue(null)
    useDetectionStore.getState().addDetections([verse("John 3:16", "For God")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("shows the newest of a verse and a song, here the song from its first stanza", async () => {
    const amazing = { id: 108, title: "Amazing Grace" } as Song
    invoke.mockResolvedValue(amazing)
    useDetectionStore.getState().addDetections([verse("John 3:16")])
    vi.setSystemTime(Date.now() + 1000)
    useSongDetectionStore.getState().addSongDetections([song(108)])
    vi.setSystemTime(Date.now() + SETTLE_MS)

    expect(showTopHeard()).toBe(true)
    await flush()
    expect(invoke).toHaveBeenCalledWith("get_song", { hymnal: "sda", id: 108 })
    expect(showSong).toHaveBeenCalledWith(amazing, 0)
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("shows the hymn that was called, not a verse guessed from the same words", async () => {
    const amazing = { id: 14, title: "Amazing Grace" } as Song
    invoke.mockResolvedValue(amazing)
    useSongDetectionStore.getState().addSongDetections([song(14)])
    // The search by meaning waits for the end of the sentence, so it lands later.
    vi.setSystemTime(Date.now() + 1500)
    useDetectionStore
      .getState()
      .addDetections([{ ...verse("Hebrews 4:16"), source: "vector", confidence: 0.6 }])

    // The guess changed nothing at the top, so it doesn't hold the press back either.
    expect(showTopHeard()).toBe(true)
    await flush()
    expect(showSong).toHaveBeenCalledWith(amazing, 0)
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("shows nothing when a Take lands while the verse is still loading", async () => {
    let answer!: (v: Verse | null) => void
    invoke.mockImplementation((cmd) =>
      cmd === "get_verse"
        ? new Promise((r) => (answer = r as typeof answer))
        : Promise.resolve(undefined),
    )
    useDetectionStore.getState().addDetections([verse("John 3:16")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    useBroadcastStore.getState().take()
    answer(FULL)
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("shows nothing when B is pressed on an empty screen while the verse loads", async () => {
    let answer!: (v: Verse | null) => void
    invoke.mockImplementation((cmd) =>
      cmd === "get_verse"
        ? new Promise((r) => (answer = r as typeof answer))
        : Promise.resolve(undefined),
    )
    useBroadcastStore.getState().clearProgram()
    useDetectionStore.getState().addDetections([verse("John 3:16")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    useBroadcastStore.getState().toggleBlack()
    answer(FULL)
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("shows the loaded verse when nothing else happened meanwhile", async () => {
    invoke.mockImplementation((cmd) => Promise.resolve(cmd === "get_verse" ? FULL : undefined))
    useDetectionStore.getState().addDetections([verse("John 3:16")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showVerse).toHaveBeenCalledWith(FULL)
  })

  it("shows only the newest of two presses whose lookups land out of order", async () => {
    const answers: ((s: Song | null) => void)[] = []
    invoke.mockImplementation((cmd) =>
      cmd === "get_song"
        ? new Promise((r) => answers.push(r as (s: Song | null) => void))
        : Promise.resolve(undefined),
    )
    useSongDetectionStore.getState().addSongDetections([song(108)])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    showTopHeard()
    const newer = { id: 108, title: "Newer" } as Song
    answers[1](newer)
    answers[0]({ id: 108, title: "Older" } as Song)
    await flush()
    expect(showSong).toHaveBeenCalledTimes(1)
    expect(showSong).toHaveBeenCalledWith(newer, 0)
  })

  it("shows nothing for a song that cannot be loaded, and says so", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    invoke.mockResolvedValue(null)
    useSongDetectionStore.getState().addSongDetections([song(108)])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showSong).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("Couldn't load Amazing Grace", expect.anything())
  })

  it("says nothing of a song that failed to load after the operator moved on", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    let answer!: (s: Song | null) => void
    invoke.mockImplementation((cmd) =>
      cmd === "get_song"
        ? new Promise((r) => (answer = r as typeof answer))
        : Promise.resolve(undefined),
    )
    useSongDetectionStore.getState().addSongDetections([song(108)])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    useBroadcastStore.getState().take()
    answer(null)
    await flush()
    expect(showSong).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe("showTopHeard after Try it", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    useDetectionStore.getState().clearDetections()
  })

  it("passes over what Try it heard, and shows what the service hears", async () => {
    // Long before any other test's clock, so the practice mark never reaches them.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date(2000, 0, 1))
    invoke.mockReset()
    invoke.mockImplementation((cmd) => Promise.resolve(cmd === "get_verse" ? FULL : undefined))
    const showVerse = vi.spyOn(bibleActions, "showVerse").mockImplementation(() => {})
    const info = vi.spyOn(notify, "info").mockImplementation(() => {})

    useDetectionStore.getState().addDetections([verse("John 3:16")])
    markPracticeHeard()
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(showTopHeard()).toBe(false)
    expect(info).toHaveBeenCalledWith("Nothing heard yet", expect.anything())
    await flush()
    expect(showVerse).not.toHaveBeenCalled()

    useDetectionStore.getState().addDetections([verse("Romans 8:28")])
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(showTopHeard()).toBe(true)
    await flush()
    expect(showVerse).toHaveBeenCalledWith(FULL)
  })
})

describe("heard passages and chapters in Heard today", () => {
  const romans = (n: number): Verse => ({
    ...FULL,
    id: n,
    book_number: 45,
    book_name: "Romans",
    chapter: 8,
    verse: n,
    text: `Romans 8:${n} words`,
  })
  const ROMANS_8 = Array.from({ length: 39 }, (_, i) => romans(i + 1))
  const heard = (extra: Partial<DetectionResult>): DetectionResult => ({
    ...verse("Romans 8:1–11"),
    book_name: "Romans",
    book_number: 45,
    chapter: 8,
    verse: 1,
    verse_end: 11,
    ...extra,
  })

  beforeEach(() => {
    forgetChapters()
    invoke.mockReset()
    invoke.mockImplementation((cmd, args) => {
      if (cmd === "get_chapter") return Promise.resolve(ROMANS_8)
      if (cmd === "get_verse") return Promise.resolve(romans((args as { verse: number }).verse))
      return Promise.resolve(undefined)
    })
    useScheduleStore.setState({ items: [] })
  })

  afterEach(() => vi.restoreAllMocks())

  it("shows a heard passage whole, loaded in one call", async () => {
    const show = vi.spyOn(scheduleActions, "showPassage").mockImplementation(() => {})
    await showHeardVerse(heard({}))
    expect(show).toHaveBeenCalledWith(ROMANS_8.slice(0, 11), "Romans 8:1–11")
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["get_chapter"])
  })

  it("shows a heard chapter from its first verse", async () => {
    const show = vi.spyOn(bibleActions, "showVerse").mockImplementation(() => {})
    await showHeardVerse(
      heard({ verse_ref: "Romans 8", verse_end: undefined, is_chapter_only: true }),
    )
    expect(show).toHaveBeenCalledWith(romans(1))
  })

  it("adds a heard passage to the schedule as one item, and a chapter as the chapter", async () => {
    await addHeardVerse(heard({}))
    await addHeardVerse(
      heard({ verse_ref: "Romans 8", verse_end: undefined, is_chapter_only: true }),
    )
    const items = useScheduleStore.getState().items
    expect(
      items.map((i) => i.kind === "scripture" && [i.reference, i.verses.length, !!i.isChapterOnly]),
    ).toEqual([
      ["Romans 8:1–11", 11, false],
      ["Romans 8", 1, true],
    ])
  })

  it("shows and adds a passage's first verse when its chapter can't be loaded", async () => {
    const bible = invoke.getMockImplementation()!
    invoke.mockImplementation((cmd, args) =>
      cmd === "get_chapter" ? Promise.reject(new Error("db busy")) : bible(cmd, args),
    )
    const show = vi.spyOn(bibleActions, "showVerse").mockImplementation(() => {})
    await showHeardVerse(heard({}))
    expect(show).toHaveBeenCalledWith(romans(1))
    await addHeardVerse(heard({}))
    expect(useScheduleStore.getState().items).toMatchObject([
      { kind: "scripture", verses: [{ verse: 1 }] },
    ])
  })

  it("says so and adds nothing when the words can't be loaded", async () => {
    invoke.mockImplementation(() => Promise.reject(new Error("db closed")))
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    await addHeardVerse(heard({}))
    expect(useScheduleStore.getState().items).toEqual([])
    expect(warn).toHaveBeenCalledWith("Couldn't load Romans 8:1–11", expect.anything())
  })

  it("knows a page of a heard passage, or a verse of a heard chapter, is on screen", () => {
    const passage = heard({})
    expect(heardShows(passage, "Romans 8:1–4", [1, 2, 3, 4])).toBe(true)
    expect(heardShows(passage, "Romans 8:9–12", [9, 10, 11, 12])).toBe(false)
    expect(heardShows(passage, "Romans 9:1–4", [1, 2, 3, 4])).toBe(false)
    const chapter = heard({ verse_ref: "Romans 8", verse_end: undefined, is_chapter_only: true })
    expect(heardShows(chapter, "Romans 8:28", [28])).toBe(true)
    const one = heard({ verse_ref: "Romans 8:1", verse_end: undefined })
    expect(heardShows(one, "Romans 8:1", [1])).toBe(true)
    expect(heardShows(one, "Romans 8:1–4", [1, 2, 3, 4])).toBe(false)
  })
})
