import { sermon, wordCount } from "@/engine/sermon"
import { summaryDeck } from "@/engine/summary-deck"
import { useCloudStore } from "@/stores/cloud-store"
import { sermonPart, useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/** Words in this sermon's final transcript segments. Recomputed only when a segment lands. */
let cachedSegments: unknown = null
let cachedFirst = 0
let cachedSkipped: unknown = null
let cachedWords = 0
function wordsHeard(
  segments: { text: string }[],
  first: number,
  skipped: readonly (readonly [number, number])[],
): number {
  if (segments !== cachedSegments || first !== cachedFirst || skipped !== cachedSkipped) {
    cachedSegments = segments
    cachedFirst = first
    cachedSkipped = skipped
    cachedWords = sermonPart(segments, first, skipped).reduce((n, s) => n + wordCount(s.text), 0)
  }
  return cachedWords
}

/**
 * Words in this sermon's final transcript, or the words at its stop once it
 * has stopped. Renders on every final segment, so keep it in a small
 * component.
 */
export function useWordsHeard(): number {
  const first = useSermonSummaryStore((s) => s.firstSegment)
  const skipped = useSermonSummaryStore((s) => s.skipped)
  const atStop = useSermonSummaryStore((s) => s.wordsAtStop)
  const live = useTranscriptStore((s) =>
    atStop === null ? wordsHeard(s.segments, first, skipped) : 0,
  )
  return atStop ?? live
}

/** Whether any of this sermon's words are heard yet. Renders only when that changes. */
export function useHeardAny(): boolean {
  const first = useSermonSummaryStore((s) => s.firstSegment)
  const skipped = useSermonSummaryStore((s) => s.skipped)
  const atStop = useSermonSummaryStore((s) => s.wordsAtStop)
  const live = useTranscriptStore((s) =>
    atStop === null ? wordsHeard(s.segments, first, skipped) > 0 : false,
  )
  return atStop === null ? live : atStop > 0
}

/** Sermon summary state for components. The refresh loop lives in the engine. */
export function useSermonSummary() {
  const enabled = useSermonSummaryStore((s) => s.enabled)
  const status = useSermonSummaryStore((s) => s.status)
  const paragraphs = useSermonSummaryStore((s) => s.paragraphs)
  const mine = useSermonSummaryStore((s) => s.mine)
  const lastUpdatedAt = useSermonSummaryStore((s) => s.lastUpdatedAt)
  const generation = useSermonSummaryStore((s) => s.generation)
  const title = useSermonSummaryStore((s) => s.title)
  const capped = useSermonSummaryStore((s) => s.capped)
  const cloud = useCloudStore((s) => s.phase)
  return {
    enabled,
    status,
    paragraphs,
    mine,
    title,
    capped,
    cloud,
    lastUpdatedAt,
    generation,
    refreshNow: sermon.refresh,
    addToSchedule: summaryDeck.add,
    cueInPreview: summaryDeck.cue,
    bringBackDropped: summaryDeck.bringBack,
    toggle: sermon.toggle,
    exportSummary: sermon.exportSummary,
    saveEarlier: sermon.saveEarlier,
    dismissEarlier: sermon.dismissEarlier,
  }
}
