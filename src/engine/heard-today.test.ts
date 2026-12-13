import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, Song, SongDetectionResult, Verse } from "@/types"

const invoke = vi.hoisted(() => vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>())
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { bibleActions } from "@/hooks/use-bible"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions } from "@/stores/schedule-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { heardEntries, markPracticeHeard, showTopHeard } from "./heard-today"
import { SETTLE_MS } from "./island"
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
    useDetectionStore.getState().addDetection(verse("John 3:16", "For God"))

    const info = vi.spyOn(notify, "info").mockImplementation(() => {})
    expect(showTopHeard()).toBe(false)
    expect(info).toHaveBeenCalledWith("Something new was just heard", expect.anything())
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(showTopHeard()).toBe(true)
    await flush()
    expect(invoke).toHaveBeenCalledWith("get_verse", expect.objectContaining({ verse: 16 }))
    expect(showVerse).toHaveBeenCalledWith(full)
    expect(showSong).not.toHaveBeenCalled()
  })

  it("keeps the screen and says so when the full verse cannot be loaded", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    invoke.mockRejectedValue(new Error("no database"))
    useDetectionStore.getState().addDetection(verse("John 3:16", "For God"))
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("Couldn't load John 3:16", expect.anything())
  })

  it("keeps the screen when the translation has no such verse", async () => {
    const warn = vi.spyOn(notify, "warn").mockImplementation(() => {})
    invoke.mockResolvedValue(null)
    useDetectionStore.getState().addDetection(verse("John 3:16", "For God"))
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("shows the newest of a verse and a song, here the song from its first stanza", async () => {
    const amazing = { id: 108, title: "Amazing Grace" } as Song
    invoke.mockResolvedValue(amazing)
    useDetectionStore.getState().addDetection(verse("John 3:16"))
    vi.setSystemTime(Date.now() + 1000)
    useSongDetectionStore.getState().addSongDetections([song(108)])
    vi.setSystemTime(Date.now() + SETTLE_MS)

    expect(showTopHeard()).toBe(true)
    await flush()
    expect(invoke).toHaveBeenCalledWith("get_song", { hymnal: "sda", id: 108 })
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
    useDetectionStore.getState().addDetection(verse("John 3:16"))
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
    useDetectionStore.getState().addDetection(verse("John 3:16"))
    vi.setSystemTime(Date.now() + SETTLE_MS)
    showTopHeard()
    useBroadcastStore.getState().toggleBlack()
    answer(FULL)
    await flush()
    expect(showVerse).not.toHaveBeenCalled()
  })

  it("shows the loaded verse when nothing else happened meanwhile", async () => {
    invoke.mockImplementation((cmd) => Promise.resolve(cmd === "get_verse" ? FULL : undefined))
    useDetectionStore.getState().addDetection(verse("John 3:16"))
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

    useDetectionStore.getState().addDetection(verse("John 3:16"))
    markPracticeHeard()
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(showTopHeard()).toBe(false)
    expect(info).toHaveBeenCalledWith("Nothing heard yet", expect.anything())
    await flush()
    expect(showVerse).not.toHaveBeenCalled()

    useDetectionStore.getState().addDetection(verse("Romans 8:28"))
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(showTopHeard()).toBe(true)
    await flush()
    expect(showVerse).toHaveBeenCalledWith(FULL)
  })
})
