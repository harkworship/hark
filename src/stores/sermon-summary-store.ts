import { create } from "zustand"

/** Lifecycle of the rolling sermon summary. */
export type SummaryStatus = "idle" | "updating" | "error"

interface SermonSummaryState {
  /** The Sermon toggle on the transcript panel. */
  enabled: boolean
  status: SummaryStatus
  /** Latest full prose summary ("" until the first run). */
  summaryText: string
  /** The same summary split into paragraphs (one slide each on Present). */
  paragraphs: string[]
  /** Epoch ms of the last successful refresh; null before the first. */
  lastUpdatedAt: number | null
  /** Final-transcript word count at the last successful refresh. */
  wordCountAtLastRun: number
  errorMessage: string | null
  /**
   * Stable deck id for "Present" — generated once per app session so
   * re-presenting updates the SAME schedule item instead of duplicating.
   */
  presentationId: string

  setEnabled: (enabled: boolean) => void
  setStatus: (status: SummaryStatus) => void
  applyResult: (text: string, paragraphs: string[], wordCount: number, now: number) => void
  setError: (message: string) => void
  reset: () => void
}

const initialPresentationId = crypto.randomUUID()

export const useSermonSummaryStore = create<SermonSummaryState>((set) => ({
  enabled: false,
  status: "idle",
  summaryText: "",
  paragraphs: [],
  lastUpdatedAt: null,
  wordCountAtLastRun: 0,
  errorMessage: null,
  presentationId: initialPresentationId,

  setEnabled: (enabled) => set({ enabled }),
  setStatus: (status) => set({ status }),
  applyResult: (summaryText, paragraphs, wordCountAtLastRun, lastUpdatedAt) =>
    set({ summaryText, paragraphs, wordCountAtLastRun, lastUpdatedAt, status: "idle", errorMessage: null }),
  setError: (errorMessage) =>
    set({ status: "error", errorMessage }),
  reset: () =>
    set((state) => ({
      status: "idle",
      summaryText: "",
      paragraphs: [],
      lastUpdatedAt: null,
      wordCountAtLastRun: 0,
      errorMessage: null,
      // Preserve enabled and presentationId
      enabled: state.enabled,
      presentationId: state.presentationId,
    })),
}))

/* -------------------------------------------------------------------------- */
/*  Pure rolling-refresh gate                                                  */
/* -------------------------------------------------------------------------- */

export const REFRESH_MIN_NEW_WORDS = 150
export const REFRESH_MIN_INTERVAL_MS = 60_000

/**
 * Should the rolling loop call the summarizer now? Pure so the cadence rules
 * are unit-testable: one in-flight call max (status gate), enough new
 * material, and not too soon after the last run (first run skips the clock —
 * the word gate alone decides).
 */
export function shouldRefresh(
  s: Pick<SermonSummaryState, "status" | "lastUpdatedAt" | "wordCountAtLastRun">,
  now: number,
  finalWordCount: number,
): boolean {
  if (s.status === "updating") return false
  if (finalWordCount - s.wordCountAtLastRun < REFRESH_MIN_NEW_WORDS) return false
  if (s.lastUpdatedAt !== null && now - s.lastUpdatedAt < REFRESH_MIN_INTERVAL_MS) return false
  return true
}
