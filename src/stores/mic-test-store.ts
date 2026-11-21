import { create } from "zustand"
import { useTranscriptStore } from "./transcript-store"

interface MicTestState {
  /** The test card is showing the words Hark hears. */
  open: boolean
  /** Hark started listening for the test, so ending the test stops it. */
  ownsListening: boolean
  /** Transcript segments that came before the test, which it does not show. */
  from: number
}

const CLOSED: MicTestState = { open: false, ownsListening: false, from: 0 }

/** Test mic in Settings. `micTest` in the mic engine opens and stops it. */
export const useMicTest = create<MicTestState>(() => CLOSED)

/**
 * Close the test card. When the test started listening itself, the words it
 * heard go too: they were never part of the service.
 */
export function closeMicTest(): void {
  const { open, ownsListening, from } = useMicTest.getState()
  if (!open) return
  useMicTest.setState(CLOSED)
  if (!ownsListening) return
  useTranscriptStore.setState((s) => ({ segments: s.segments.slice(0, from), currentPartial: "" }))
}
