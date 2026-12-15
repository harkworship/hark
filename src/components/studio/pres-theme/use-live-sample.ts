import { useMemo } from "react"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"

/** The live summary's first point, when there is one. */
export function useLiveSample(): { text: string; title: string } | null {
  const text = useSermonSummaryStore((s) => s.paragraphs[0])
  const title = useSermonSummaryStore((s) => s.title)
  return useMemo(() => (text ? { text, title } : null), [text, title])
}
