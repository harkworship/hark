import { sermon, wordCount } from "@/engine/sermon"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/** Words in this sermon's final transcript segments. Recomputed only when a segment lands. */
let cachedSegments: unknown = null
let cachedFirst = 0
let cachedWords = 0
function wordsHeard(segments: { text: string }[], first: number): number {
  if (segments !== cachedSegments || first !== cachedFirst) {
    cachedSegments = segments
    cachedFirst = first
    cachedWords = segments.slice(first).reduce((n, s) => n + wordCount(s.text), 0)
  }
  return cachedWords
}

/** Sermon summary state for components. The refresh loop lives in the engine. */
export function useSermonSummary() {
  const enabled = useSermonSummaryStore((s) => s.enabled)
  const status = useSermonSummaryStore((s) => s.status)
  const paragraphs = useSermonSummaryStore((s) => s.paragraphs)
  const mine = useSermonSummaryStore((s) => s.mine)
  const lastUpdatedAt = useSermonSummaryStore((s) => s.lastUpdatedAt)
  const first = useSermonSummaryStore((s) => s.firstSegment)
  const words = useTranscriptStore((s) => wordsHeard(s.segments, first))
  return {
    enabled,
    status,
    paragraphs,
    mine,
    lastUpdatedAt,
    wordsHeard: words,
    refreshNow: sermon.refresh,
    present: sermon.present,
    toggle: sermon.toggle,
    exportSummary: sermon.exportSummary,
  }
}
