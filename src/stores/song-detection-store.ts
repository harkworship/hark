import { create } from "zustand"
import type { SongDetectionResult } from "@/types"

/** Stable de-dup key for a detection: a song is unique per hymnal. */
export const keyOf = (d: SongDetectionResult) => `${d.hymnalSlug}:${d.songId}`

interface SongDetectionState {
  songDetections: SongDetectionResult[]
  /** When each song was last heard (ms since epoch), by {@link keyOf}. */
  heardAt: Record<string, number>
  /** When each listed song was first on air, by {@link keyOf}. */
  shownAt: Record<string, number>

  addSongDetections: (incoming: SongDetectionResult[]) => void
  removeSongDetection: (key: string) => void
  clearSongDetections: () => void
  /** Note that a listed song went on air, by whatever route. */
  markShown: (key: string) => void
}

export const useSongDetectionStore = create<SongDetectionState>((set) => ({
  songDetections: [],
  heardAt: {},
  shownAt: {},

  addSongDetections: (incoming) =>
    set((state) => {
      // Sort within the incoming batch by confidence descending (defensive).
      const sorted = [...incoming].sort((a, b) => b.confidence - a.confidence)

      // Evict older copies of re-detected songs so they don't stay pinned above
      // what was just sung. The newest batch always leads, at its current score.
      const incomingKeys = new Set(sorted.map(keyOf))
      const prior = state.songDetections.filter((d) => !incomingKeys.has(keyOf(d)))

      // Prepend new batch; trim oldest from the tail to honour the size cap.
      const now = Date.now()
      const heardAt = { ...state.heardAt }
      for (const d of sorted) heardAt[keyOf(d)] = now
      return { songDetections: [...sorted, ...prior].slice(0, 50), heardAt }
    }),
  removeSongDetection: (key) =>
    set((state) => ({
      songDetections: state.songDetections.filter((d) => keyOf(d) !== key),
    })),
  clearSongDetections: () => set({ songDetections: [], heardAt: {}, shownAt: {} }),
  markShown: (key) =>
    set((state) =>
      state.shownAt[key] !== undefined
        ? state
        : { shownAt: { ...state.shownAt, [key]: Date.now() } },
    ),
}))
