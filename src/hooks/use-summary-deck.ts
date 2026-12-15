import { useState } from "react"
import { deckKeys, useSummaryDeck } from "@/engine/summary-deck"
import { deckMeta, slidePoint, type RowState } from "@/lib/summary-points"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"

/** Where the summary's deck stands: in the schedule or not, and which points are on air and in Preview. */
export function useDeckMarks() {
  const id = useSermonSummaryStore((s) => s.presentationId)
  // A rewrite renumbers keys, so read them again with every change of points.
  useSermonSummaryStore((s) => s.paragraphs)
  const inSchedule = useScheduleStore((s) =>
    s.items.some((i) => i.kind === "presentation" && i.presentationId === id),
  )
  const airId = useBroadcastStore((s) => s.programSlide?.id ?? null)
  const previewId = useBroadcastStore((s) => s.previewSlide?.id ?? null)
  const wording = useSummaryDeck((s) => s.newWording)
  const keys = inSchedule ? deckKeys(id) : []
  const indexOf = (slideId: string | null) => {
    const key = slideId ? slidePoint(id, slideId)?.key : undefined
    return key === undefined ? -1 : keys.indexOf(key)
  }
  return {
    inSchedule,
    onAir: indexOf(airId),
    preview: indexOf(previewId),
    newWording: previewId !== null && wording === previewId,
  }
}

/** The meta line and dot of a schedule row, when it is a summary deck. Null for any other row. */
export function useSummaryRowMeta(presentationId: string | null) {
  const [now] = useState(() => Date.now())
  const info = useSummaryDeck((s) => (presentationId ? s.decks[presentationId] : undefined))
  const current = useSermonSummaryStore((s) => s.presentationId)
  const enabled = useSermonSummaryStore((s) => s.enabled)
  const stopped = useSermonSummaryStore((s) => s.wordsAtStop !== null)
  const problem = useSermonSummaryStore((s) => s.cloudProblem !== null || s.capped)
  if (!info || !presentationId) return null
  const live = presentationId === current && enabled && !stopped
  const state: RowState = !live ? "plain" : problem ? "problem" : "updating"
  return deckMeta({
    points: info.points,
    state,
    startedAt: info.startedAt,
    earlier: presentationId !== current,
    now,
  })
}

/** Whether the summary has points and no deck in the schedule. */
export function useCanAddSummary(): boolean {
  const id = useSermonSummaryStore((s) => s.presentationId)
  const points = useSermonSummaryStore((s) => s.paragraphs.length)
  const inSchedule = useScheduleStore((s) =>
    s.items.some((i) => i.kind === "presentation" && i.presentationId === id),
  )
  return points > 0 && !inSchedule
}
