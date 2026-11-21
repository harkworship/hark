import { beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, Verse } from "@/types"
import { useBibleStore } from "@/stores/bible-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { handleDetections, startDetectionEvents } from "./detection"
import { transcription } from "./transcription"

const pending = new Map<number, (v: Verse | null) => void>()
const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { verse: number }) =>
    cmd === "get_verse"
      ? new Promise((resolve) => pending.set(args.verse, resolve))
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
  useBibleStore.setState({ pendingNavigation: null })
  useScheduleStore.setState({ items: [] })
})

describe("handleDetections", () => {
  it("keeps the newer detection in Preview when an older lookup finishes last", async () => {
    const older = handleDetections([detection(16)])
    const newer = handleDetections([detection(17)])
    pending.get(17)!(verse(17))
    await newer
    pending.get(16)!(verse(16))
    await older

    expect(useBibleStore.getState().pendingNavigation?.verse).toBe(17)
    // The late batch is still queued, it just does not take over Preview.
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

    expect(useBibleStore.getState().pendingNavigation?.verse).toBe(16)
  })

  it("drops a batch whose transcription stopped while its verse was looked up", async () => {
    const late = handleDetections([detection(16)])
    await transcription.stop()
    pending.get(16)!(verse(16))
    await late

    expect(useBibleStore.getState().pendingNavigation).toBeNull()
    expect(useScheduleStore.getState().items).toEqual([])
  })

  it("moves the Bible panel to a detection without cueing it again", async () => {
    const batch = handleDetections([detection(16)])
    pending.get(16)!(verse(16))
    await batch

    expect(useBibleStore.getState().pendingNavigation).toMatchObject({ verse: 16, cue: false })
  })
})

describe("detection events", () => {
  beforeEach(() => {
    useDetectionStore.setState({ detections: [] })
    useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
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
    expect(useBibleStore.getState().pendingNavigation).toBeNull()
  })
})
