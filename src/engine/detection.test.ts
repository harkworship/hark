// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, ReadingAdvance, Song, SongDetectionResult, Verse } from "@/types"
import type { Slide } from "@/types/presentation"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import {
  handleDetections,
  handleReadingAdvance,
  handleSongDetections,
  startDetectionEvents,
} from "./detection"
import { island } from "./island"
import { startKeymap } from "./keymap"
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
  useSettingsStore.setState({
    autoTake: false,
    addHeardToSchedule: true,
    confidenceThreshold: 0.8,
    cooldownMs: 2500,
  })
  // Hands-off mode remembers its last take, so each test starts well after it.
  now += 60_000
  vi.spyOn(Date, "now").mockImplementation(() => now)
})

let now = 1_000_000

afterEach(() => vi.restoreAllMocks())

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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    const done = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await done

    expect(island.get().heard[0]?.text).toBe("verse 16")
    expect(take).not.toHaveBeenCalled()
    expect(island.showHeard()).toBe(true)
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(take).toHaveBeenCalledTimes(1)
    expect(island.get().heard).toEqual([])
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

  it("calls a hit below the threshold Maybe and leaves it out of the schedule", async () => {
    useSettingsStore.setState({ confidenceThreshold: 0.97 })
    await hear(detection(16))
    expect(island.get().heard[0]?.maybe).toBe(true)
    expect(scheduled()).toEqual([])
  })

  it("waits out the cooldown before taking another hit live", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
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
    vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {
      live.push(useBibleStore.getState().selectedVerse?.verse)
    })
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
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", cancelable: true }))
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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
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
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    handleReadingAdvance(advance(16))
    expect(take).not.toHaveBeenCalled()
    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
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

  it("drops a batch whose transcription stopped while its verse was looked up", async () => {
    const late = handleDetections([detection(16)])
    await transcription.stop()
    pending.get(16)!(verse(16))
    await late

    expect(island.get().heard).toEqual([])
    expect(useBibleStore.getState().selectedVerse).toBeNull()
    expect(useScheduleStore.getState().items).toEqual([])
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
        data: { book_number: 43, book_name: "John", chapter: 3, verse: 17, verse_text: "" },
      },
    })
    stop()

    expect(useDetectionStore.getState().detections).toEqual([])
    expect(pending.size).toBe(0)
    expect(useBibleStore.getState().selectedVerse).toBeNull()
  })
})
