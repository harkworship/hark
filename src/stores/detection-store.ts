import { create } from "zustand"
import type { DetectionResult } from "@/types"

interface DetectionState {
  detections: DetectionResult[]
  autoMode: boolean
  confidenceThreshold: number

  addDetection: (detection: DetectionResult) => void
  addDetections: (detections: DetectionResult[]) => void
  setDetections: (detections: DetectionResult[]) => void
  removeDetection: (verseRef: string) => void
  clearDetections: () => void
  setAutoMode: (auto: boolean) => void
  setConfidenceThreshold: (threshold: number) => void
}

export const useDetectionStore = create<DetectionState>((set) => ({
  detections: [],
  autoMode: false,
  confidenceThreshold: 0.8,

  addDetection: (detection) =>
    set((state) => {
      // Recency-first: a re-detected verse always moves to the front at its
      // current confidence (same policy as addDetections).
      const prior = state.detections.filter((d) => d.verse_ref !== detection.verse_ref)
      return { detections: [detection, ...prior].slice(0, 50) }
    }),
  addDetections: (incoming) =>
    set((state) => {
      // Sort within the incoming batch by confidence descending (backend already
      // does this, but be defensive so the highest-confidence hit leads).
      const sorted = [...incoming].sort((a, b) => b.confidence - a.confidence)

      // Collect the verse_refs that are arriving in this batch so we can evict
      // their stale occurrences from the accumulated list.  Recency always wins
      // position: what was just spoken is what the operator needs NOW.
      // Confidence value: we use the incoming confidence as-is — displaying the
      // freshly-computed score is more useful than preserving a stale high score
      // from minutes ago.
      const incomingRefs = new Set(sorted.map((d) => d.verse_ref))

      // Strip old occurrences of re-detected verses so they don't pin to top.
      const prior = state.detections.filter((d) => !incomingRefs.has(d.verse_ref))

      // Prepend the new batch; trim oldest from the tail to honour the size cap.
      return { detections: [...sorted, ...prior].slice(0, 50) }
    }),
  setDetections: (detections) => set({ detections }),
  removeDetection: (verseRef) =>
    set((state) => ({
      detections: state.detections.filter((d) => d.verse_ref !== verseRef),
    })),
  clearDetections: () => set({ detections: [] }),
  setAutoMode: (autoMode) => set({ autoMode }),
  setConfidenceThreshold: (confidenceThreshold) =>
    set({ confidenceThreshold }),
}))
