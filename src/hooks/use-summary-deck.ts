import { useEffect, useState } from "react"
import { useIsland } from "@/engine/island"
import { deckKeys, useSummaryDeck } from "@/engine/summary-deck"
import { BUSY_SHOWS_AFTER_MS, summaryChip, type ChipInput } from "@/lib/summary-chip"
import { deckMeta, slidePoint, type RowState } from "@/lib/summary-points"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useCloudStore } from "@/stores/cloud-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"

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

/**
 * What the island's summary chip reads. Busy needs three minutes of busy
 * replies, so this wakes once when they have run that long.
 */
export function useChipInput(): ChipInput {
  const sermonOn = useSermonSummaryStore((s) => s.enabled)
  const summariesOn = useSettingsStore((s) => s.summariesEnabled)
  const signedOut = useCloudStore((s) => s.phase === "signedOut")
  const accountOffline = useCloudStore((s) => s.offline)
  const cloudProblem = useSermonSummaryStore((s) => s.cloudProblem?.kind ?? null)
  const busySince = useSermonSummaryStore((s) => s.busySince)
  const micProblem = useIsland((s) => s.problem !== null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (busySince === null) return
    const left = Math.max(0, busySince + BUSY_SHOWS_AFTER_MS - Date.now())
    const wake = setTimeout(() => setNow(Date.now()), left)
    return () => clearTimeout(wake)
  }, [busySince])

  return {
    sermonOn,
    summariesOn,
    signedOut,
    cloudProblem,
    accountOffline,
    busySince,
    now,
    micProblem,
  }
}

/** The meta line and dot of a schedule row, when it is a summary deck. Null for any other row. */
export function useSummaryRowMeta(presentationId: string | null) {
  const [now] = useState(() => Date.now())
  const info = useSummaryDeck((s) => (presentationId ? s.decks[presentationId] : undefined))
  const current = useSermonSummaryStore((s) => s.presentationId)
  const enabled = useSermonSummaryStore((s) => s.enabled)
  const stopped = useSermonSummaryStore((s) => s.wordsAtStop !== null)
  const failed = useSermonSummaryStore((s) => s.capped || s.status === "error")
  // Nothing is summarised until sign-in finishes, so a row mid sign-in isn't updating either.
  const signingIn = useCloudStore((s) => s.phase === "signingIn")
  const chip = useChipInput()
  if (!info || !presentationId) return null
  // The row agrees with the island chip, even while a mic problem has the island instead.
  const problem = failed || signingIn || summaryChip({ ...chip, micProblem: false }) !== null
  const live = presentationId === current && enabled && !stopped && chip.summariesOn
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
