import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetectionResult, SongDetectionResult, VerseRenderData } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import { startHeardShown } from "./heard-shown"

const heardVerse = (verse: number) =>
  ({
    verse_ref: `John 3:${verse}`,
    book_number: 43,
    chapter: 3,
    verse,
    verse_text: "words",
  }) as DetectionResult
const heardSong = (title: string, number: string | null) =>
  ({ title, number, songId: `${title}-${number}` }) as unknown as SongDetectionResult

const air = (program: Partial<VerseRenderData> | null) =>
  useBroadcastStore.setState({ program: program as VerseRenderData | null })
const song = (title: string, number: string | null) =>
  air({ reference: title, segments: [], song: { title, number } as VerseRenderData["song"] })

const markVerse = vi.fn()
const markSong = vi.fn()
let stop: () => void

beforeEach(() => {
  air(null)
  markVerse.mockReset()
  markSong.mockReset()
  useDetectionStore.setState({
    detections: [heardVerse(16), heardVerse(3)],
    markShown: markVerse,
  })
  useSongDetectionStore.setState({
    songDetections: [
      heardSong("Amazing Grace", "108"),
      heardSong("Amazing Grace", null),
      heardSong("Be Thou My Vision", "4"),
    ],
    markShown: markSong,
  })
  stop = startHeardShown()
})
afterEach(() => stop())

describe("marking what was heard as shown", () => {
  it("marks the verse that goes on air, from anywhere, and no other", () => {
    air({ reference: "John 3:16 (KJV)", segments: [] })
    expect(markVerse.mock.calls).toEqual([["John 3:16"]])
    expect(markSong).not.toHaveBeenCalled()
  })

  it("marks a song by title and number, and one heard without a number by title", () => {
    song("Amazing Grace", "108")
    expect(markSong).toHaveBeenCalledTimes(2)
    markSong.mockReset()
    // Another book's Amazing Grace is a different hymn.
    song("Amazing Grace", "7")
    expect(markSong).toHaveBeenCalledTimes(1)
    expect(markVerse).not.toHaveBeenCalled()
  })

  it("does nothing when the screen clears, or once it is stopped", () => {
    air({ reference: "John 3:16 (KJV)", segments: [] })
    markVerse.mockReset()
    air(null)
    expect(markVerse).not.toHaveBeenCalled()
    stop()
    air({ reference: "John 3:16 (KJV)", segments: [] })
    expect(markVerse).not.toHaveBeenCalled()
  })
})
