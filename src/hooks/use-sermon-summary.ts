import { sermon, wordCount } from "@/engine/sermon"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"

/** Words in final transcript segments. Recomputed only when a segment lands. */
let cachedSegments: unknown = null
let cachedWords = 0
function wordsHeard(segments: { text: string }[]): number {
  if (segments !== cachedSegments) {
    cachedSegments = segments
    cachedWords = segments.reduce((n, s) => n + wordCount(s.text), 0)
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
  const words = useTranscriptStore((s) => wordsHeard(s.segments))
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
