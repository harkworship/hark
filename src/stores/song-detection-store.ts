import { create } from "zustand"
import type { SongDetectionResult } from "@/types"

/** Stable de-dup key for a detection: a song is unique per hymnal. */
const keyOf = (d: SongDetectionResult) => `${d.hymnalSlug}:${d.songId}`

interface SongDetectionState {
  songDetections: SongDetectionResult[]

  addSongDetections: (incoming: SongDetectionResult[]) => void
  removeSongDetection: (key: string) => void
  clearSongDetections: () => void
}

export const useSongDetectionStore = create<SongDetectionState>((set) => ({
  songDetections: [],

  addSongDetections: (incoming) =>
    set((state) => {
      // Sort within the incoming batch by confidence descending (defensive).
      const sorted = [...incoming].sort((a, b) => b.confidence - a.confidence)

      // Evict older copies of re-detected songs so they don't stay pinned above
      // what was just sung. The newest batch always leads, at its current score.
      const incomingKeys = new Set(sorted.map(keyOf))
      const prior = state.songDetections.filter((d) => !incomingKeys.has(keyOf(d)))

      // Prepend new batch; trim oldest from the tail to honour the size cap.
      return { songDetections: [...sorted, ...prior].slice(0, 50) }
    }),
  removeSongDetection: (key) =>
    set((state) => ({
      songDetections: state.songDetections.filter((d) => keyOf(d) !== key),
    })),
  clearSongDetections: () => set({ songDetections: [] }),
}))
