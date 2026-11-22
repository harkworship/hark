import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult } from "@/types"
import { useDetectionStore } from "./detection-store"

const det = (
  ref: string,
  confidence: number,
  over: Partial<DetectionResult> = {},
): DetectionResult => ({
  verse_ref: ref,
  verse_text: `Text for ${ref}`,
  book_name: "Matthew",
  book_number: 40,
  chapter: 5,
  verse: 1,
  confidence,
  source: "direct",
  auto_queued: false,
  transcript_snippet: "",
  is_chapter_only: false,
  translation_id: 1,
  ...over,
})

beforeEach(() => {
  useDetectionStore.setState({ detections: [] })
})

describe("useDetectionStore.addDetections", () => {
  it("adds a batch to an empty store", () => {
    useDetectionStore.getState().addDetections([det("Matt 5:14", 0.72)])
    expect(useDetectionStore.getState().detections).toHaveLength(1)
  })

  it("sorts within a batch by confidence descending", () => {
    useDetectionStore
      .getState()
      .addDetections([det("Matt 5:14", 0.72), det("John 1:1", 0.95), det("Gen 1:1", 0.5)])
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs).toEqual(["John 1:1", "Matt 5:14", "Gen 1:1"])
  })

  it("new batch appears BEFORE older detections (recency-first)", () => {
    const store = useDetectionStore.getState()
    // Older batch of high-confidence direct hits
    store.addDetections([det("John 3:16", 1.0), det("Ps 23:1", 0.98)])
    // Newer batch with a 72% quote
    store.addDetections([det("Matt 5:14", 0.72)])
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    // Matt 5:14 (most recent) must lead, regardless of its lower confidence
    expect(refs[0]).toBe("Matt 5:14")
    expect(refs).toEqual(["Matt 5:14", "John 3:16", "Ps 23:1"])
  })

  it("preserves within-batch confidence order when prepending", () => {
    const store = useDetectionStore.getState()
    store.addDetections([det("Gen 1:1", 0.5)])
    store.addDetections([det("Mark 1:1", 0.4), det("Luke 2:1", 0.9), det("Acts 1:1", 0.7)])
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    // Newest batch sorted by confidence (Luke > Acts > Mark), then older batch
    expect(refs).toEqual(["Luke 2:1", "Acts 1:1", "Mark 1:1", "Gen 1:1"])
  })

  it("re-detected verse moves to the front (recency wins position)", () => {
    const store = useDetectionStore.getState()
    store.addDetections([det("John 3:16", 1.0), det("Ps 23:1", 0.98)])
    store.addDetections([det("John 3:16", 0.72)])
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    // John 3:16 re-detected → front; old Ps 23:1 stays as prior
    expect(refs).toEqual(["John 3:16", "Ps 23:1"])
  })

  it("re-detected verse uses incoming confidence, not the stale higher value", () => {
    const store = useDetectionStore.getState()
    store.addDetections([det("John 3:16", 1.0)])
    store.addDetections([det("John 3:16", 0.72)])
    const { detections } = useDetectionStore.getState()
    expect(detections).toHaveLength(1)
    // Fresh score, not stale 1.0
    expect(detections[0].confidence).toBe(0.72)
  })

  it("caps the list at 50 and trims the oldest entries", () => {
    const store = useDetectionStore.getState()
    // Fill with 45 older detections
    store.addDetections(Array.from({ length: 45 }, (_, i) => det(`Verse ${i}`, 0.5)))
    // Add 10 newer detections. That makes 55, so the 5 oldest get evicted
    store.addDetections(Array.from({ length: 10 }, (_, i) => det(`New ${i}`, 0.9)))
    const { detections } = useDetectionStore.getState()
    expect(detections).toHaveLength(50)
    // The 10 newest detections appear first
    expect(detections[0].verse_ref).toMatch(/^New /)
    expect(detections[9].verse_ref).toMatch(/^New /)
    // Some of the older 45 remain (the first 40)
    expect(detections[10].verse_ref).toMatch(/^Verse /)
  })
})

describe("useDetectionStore.addDetection", () => {
  it("adds a single detection to the front", () => {
    const store = useDetectionStore.getState()
    store.addDetections([det("John 3:16", 1.0)])
    store.addDetection(det("Matt 5:14", 0.72))
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs[0]).toBe("Matt 5:14")
  })

  it("re-detected verse moves to front via addDetection", () => {
    const store = useDetectionStore.getState()
    store.addDetections([det("Matt 5:14", 0.95), det("John 3:16", 0.9)])
    store.addDetection(det("John 3:16", 0.72))
    const refs = useDetectionStore.getState().detections.map((d) => d.verse_ref)
    expect(refs[0]).toBe("John 3:16")
    expect(refs).toHaveLength(2)
  })
})

describe("useDetectionStore other actions", () => {
  it("removeDetection drops the entry by verse_ref", () => {
    useDetectionStore.getState().addDetections([det("John 3:16", 0.9), det("Ps 23:1", 0.8)])
    useDetectionStore.getState().removeDetection("John 3:16")
    const { detections } = useDetectionStore.getState()
    expect(detections).toHaveLength(1)
    expect(detections[0].verse_ref).toBe("Ps 23:1")
  })

  it("clearDetections empties the list", () => {
    useDetectionStore.getState().addDetections([det("John 3:16", 0.9)])
    useDetectionStore.getState().clearDetections()
    expect(useDetectionStore.getState().detections).toEqual([])
  })

  it("setDetections replaces the list wholesale", () => {
    useDetectionStore.getState().addDetections([det("John 3:16", 0.9)])
    useDetectionStore.getState().setDetections([det("Matt 5:14", 0.72)])
    const { detections } = useDetectionStore.getState()
    expect(detections).toHaveLength(1)
    expect(detections[0].verse_ref).toBe("Matt 5:14")
  })

  it("setAutoMode toggles the flag", () => {
    expect(useDetectionStore.getState().autoMode).toBe(false)
    useDetectionStore.getState().setAutoMode(true)
    expect(useDetectionStore.getState().autoMode).toBe(true)
  })

  it("setConfidenceThreshold updates the threshold", () => {
    useDetectionStore.getState().setConfidenceThreshold(0.65)
    expect(useDetectionStore.getState().confidenceThreshold).toBe(0.65)
  })
})

describe("heard and shown times", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    useDetectionStore.getState().clearDetections()
  })
  afterEach(() => vi.useRealTimers())

  it("stamps when each verse was heard, and a re-detection moves the stamp on", () => {
    vi.setSystemTime(1_000)
    useDetectionStore.getState().addDetections([det("Matt 5:14", 0.7)])
    vi.setSystemTime(2_000)
    useDetectionStore.getState().addDetection(det("Matt 5:16", 0.7))
    expect(useDetectionStore.getState().heardAt).toEqual({ "Matt 5:14": 1_000, "Matt 5:16": 2_000 })

    vi.setSystemTime(3_000)
    useDetectionStore.getState().addDetections([det("Matt 5:14", 0.9)])
    expect(useDetectionStore.getState().heardAt["Matt 5:14"]).toBe(3_000)
  })

  it("keeps the first time a verse was shown, and Clear forgets both", () => {
    useDetectionStore.getState().addDetections([det("Matt 5:14", 0.7)])
    vi.setSystemTime(5_000)
    useDetectionStore.getState().markShown("Matt 5:14")
    vi.setSystemTime(6_000)
    useDetectionStore.getState().markShown("Matt 5:14")
    expect(useDetectionStore.getState().shownAt).toEqual({ "Matt 5:14": 5_000 })

    useDetectionStore.getState().clearDetections()
    expect(useDetectionStore.getState().heardAt).toEqual({})
    expect(useDetectionStore.getState().shownAt).toEqual({})
  })
})
