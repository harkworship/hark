import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, ScheduleItem, SongDetectionResult, Verse } from "@/types"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { programSourceKey, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { handleDetections, handleSongDetections, startDetectionEvents } from "./detection"
import { island, SETTLE_MS } from "./island"
import { transcription } from "./transcription"

const pending = new Map<number, (v: Verse | null) => void>()
const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { verse: number }) =>
    cmd === "get_verse"
      ? new Promise((resolve) => pending.set(args.verse, resolve))
      : cmd === "get_song"
        ? Promise.resolve({
            id: 250,
            title: "Amazing Grace",
            number: 250,
            sections: [
              { position: 0, label: "Verse 1", kind: "verse", text: "Amazing grace\nhow sweet" },
            ],
          })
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
  island.reset()
  useBibleStore.setState({ selectedVerse: null })
  useScheduleStore.setState({ items: [] })
  useSettingsStore.setState({ autoTake: false })
  useScheduleStore.setState({ liveItem: null })
  useBroadcastStore.setState({ program: null, programKind: null, programCountdown: null })
})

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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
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
    const take = vi.spyOn(scheduleActions, "commitLive")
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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9 })
    const done = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await done

    expect(take).toHaveBeenCalledTimes(1)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(island.get().heard).toEqual([])
  })

  it("asks about a hit hands-off mode may not take on its own", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    useSettingsStore.setState({ autoTake: true, confidenceThreshold: 0.9 })
    const done = handleDetections([{ ...detection(16), auto_queued: false }])
    pending.get(16)!(verse(16))
    await done

    expect(take).not.toHaveBeenCalled()
    expect(heardTitles()).toEqual(["John 3:16"])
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

  it("marks a title it is unsure of as Maybe, quoting its first lines", async () => {
    await handleSongDetections([song({ number: null, autoQueued: false, confidence: 0.7 })])
    expect(island.get().heard[0]).toMatchObject({
      title: "Amazing Grace",
      text: "Amazing grace\nhow sweet",
      maybe: true,
    })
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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    await readOn(17)

    expect(cue).not.toHaveBeenCalled()
    expect(take).not.toHaveBeenCalled()
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(heardTitles()).toEqual(["John 3:17"])

    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + SETTLE_MS)
    expect(island.showHeard()).toBe(true)
    expect(cue).toHaveBeenCalledTimes(1)
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes the next verse live in hands-off mode", async () => {
    useSettingsStore.setState({ autoTake: true })
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    await readOn(17)

    expect(take).toHaveBeenCalledTimes(1)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(17)
    expect(island.get().heard).toEqual([])
  })
})

describe("detection events", () => {
  beforeEach(() => {
    useDetectionStore.setState({ detections: [] })
    useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
    useBibleStore.setState({ selectedVerse: null })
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
