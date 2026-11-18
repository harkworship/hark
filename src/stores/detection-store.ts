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
      // A re-detected verse moves to the front at its current confidence, the
      // same as in addDetections.
      const prior = state.detections.filter((d) => d.verse_ref !== detection.verse_ref)
      return { detections: [detection, ...prior].slice(0, 50) }
    }),
  addDetections: (incoming) =>
    set((state) => {
      // Sort the batch by confidence, highest first. The backend already does
      // this, but the top hit has to lead either way.
      const sorted = [...incoming].sort((a, b) => b.confidence - a.confidence)

      // Collect this batch's verse_refs so older copies can be evicted. The
      // newest detection always takes the top spot, because what was just
      // spoken is what the operator needs. We show the fresh confidence rather
      // than keep an old high score from minutes ago.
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
