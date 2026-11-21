import { beforeEach, describe, expect, it } from "vitest"
import type { SongDetectionResult } from "@/types"
import { useSongDetectionStore } from "./song-detection-store"

const det = (
  songId: number,
  confidence: number,
  over: Partial<SongDetectionResult> = {},
): SongDetectionResult => ({
  hymnalSlug: "sda",
  songId,
  number: songId,
  title: `Hymn ${songId}`,
  collection: "SDA Hymnal",
  confidence,
  source: "title",
  autoQueued: false,
  transcriptSnippet: "",
  ...over,
})

beforeEach(() => {
  useSongDetectionStore.setState({ songDetections: [] })
})

describe("useSongDetectionStore", () => {
  it("adds detections", () => {
    useSongDetectionStore.getState().addSongDetections([det(1, 0.9)])
    expect(useSongDetectionStore.getState().songDetections).toHaveLength(1)
  })

  it("dedups by hymnalSlug:songId and moves a re-detected entry to the front at its current confidence", () => {
    const store = useSongDetectionStore.getState()
    store.addSongDetections([det(1, 0.6)])
    store.addSongDetections([det(1, 0.9)])
    const list = useSongDetectionStore.getState().songDetections
    expect(list).toHaveLength(1)
    expect(list[0].confidence).toBe(0.9)
  })

  it("recency wins: a re-detected song moves to front even with lower confidence", () => {
    const store = useSongDetectionStore.getState()
    store.addSongDetections([det(1, 0.9)])
    store.addSongDetections([det(1, 0.5)])
    const list = useSongDetectionStore.getState().songDetections
    expect(list).toHaveLength(1)
    // Confidence reflects the freshly-emitted score, not the stale high value.
    expect(list[0].confidence).toBe(0.5)
  })

  it("new batch appears before older detections (recency-first)", () => {
    const store = useSongDetectionStore.getState()
    store.addSongDetections([det(10, 0.95), det(11, 0.9)])
    store.addSongDetections([det(20, 0.72)])
    const ids = useSongDetectionStore.getState().songDetections.map((d) => d.songId)
    // Newest batch first, then older batch in their own confidence order
    expect(ids).toEqual([20, 10, 11])
  })

  it("re-detected song moves to front of the list", () => {
    const store = useSongDetectionStore.getState()
    store.addSongDetections([det(1, 0.95), det(2, 0.8)])
    store.addSongDetections([det(2, 0.6)])
    const ids = useSongDetectionStore.getState().songDetections.map((d) => d.songId)
    // Song 2 re-detected → moves to front; song 1 stays as prior
    expect(ids).toEqual([2, 1])
    expect(useSongDetectionStore.getState().songDetections[0].confidence).toBe(0.6)
  })

  it("treats the same songId in different hymnals as distinct", () => {
    useSongDetectionStore
      .getState()
      .addSongDetections([det(1, 0.6), det(1, 0.6, { hymnalSlug: "popular" })])
    expect(useSongDetectionStore.getState().songDetections).toHaveLength(2)
  })

  it("sorts within a batch by confidence descending", () => {
    useSongDetectionStore
      .getState()
      .addSongDetections([det(1, 0.4), det(2, 0.95), det(3, 0.7)])
    const ids = useSongDetectionStore
      .getState()
      .songDetections.map((d) => d.songId)
    expect(ids).toEqual([2, 3, 1])
  })

  it("caps the list at 50 entries", () => {
    const many = Array.from({ length: 60 }, (_, i) => det(i, i / 100))
    useSongDetectionStore.getState().addSongDetections(many)
    expect(useSongDetectionStore.getState().songDetections).toHaveLength(50)
  })

  it("removeSongDetection drops a single entry by key", () => {
    useSongDetectionStore.getState().addSongDetections([det(1, 0.9), det(2, 0.8)])
    useSongDetectionStore.getState().removeSongDetection("sda:1")
    const list = useSongDetectionStore.getState().songDetections
    expect(list).toHaveLength(1)
    expect(list[0].songId).toBe(2)
  })

  it("clearSongDetections empties the list", () => {
    useSongDetectionStore.getState().addSongDetections([det(1, 0.9)])
    useSongDetectionStore.getState().clearSongDetections()
    expect(useSongDetectionStore.getState().songDetections).toEqual([])
  })
})
