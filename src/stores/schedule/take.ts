/** Take, and how Preview moves on after it. */
import type { ScheduleSlide, ScheduleItem } from "@/types"
import { currentPreviewRevision, useBroadcastStore } from "@/stores/broadcast-store"
import { SETTLE_MS } from "@/engine/island"
import { pressedAt } from "@/lib/pressed-at"
import { useScheduleStore } from "./store"
import { rowOf } from "./items"
import { neighborWithSlides, cueItem, takeCued } from "./cue"
import { hasPreview } from "./on-screen"

/**
 * Put a slide in Preview in place of the one it showed, split another way.
 * It is the same row, so a Take that just moved Preview on still waits out
 * its pause, and a quick second Show can't air it unseen.
 */
export function restagePreview(slide: ScheduleSlide, kind: "song" | "scripture"): void {
  const guarded = movedOn !== null && movedOn.rev === currentPreviewRevision()
  useBroadcastStore
    .getState()
    .setPreview(slide.render, slide.media ?? null, slide.slide ?? null, kind)
  if (guarded && movedOn) movedOn = { at: movedOn.at, rev: currentPreviewRevision() }
}

/** Empty Preview and drop the cue behind it, so nothing can take or re-cue it. */
export function clearCue(): void {
  useScheduleStore.getState().setCued(null, 0)
  useBroadcastStore.getState().setPreview(null)
}

/**
 * After a Take, Preview moves on: to the first part of the next schedule item
 * that has one, when the item taken is in the schedule. Otherwise Preview
 * empties, so the two halves of the Slides piece never show the same thing.
 */
function cueAfterTake(taken: ScheduleItem | null): void {
  const s = useScheduleStore.getState()
  const at = rowOf(s.items, taken)
  const next = at >= 0 ? neighborWithSlides(s.items, at, 1) : null
  if (!next) {
    clearCue()
    return
  }
  s.setActiveItem(next.item.id)
  cueItem(next.item, 0)
  movedOn = { at: Date.now(), rev: currentPreviewRevision() }
}

/**
 * Put Preview on screen and move Preview on. With Preview empty this does
 * nothing, so Take never airs what the operator cleared. False when nothing
 * went up.
 */
export function takePreview(): boolean {
  if (!hasPreview(useBroadcastStore.getState())) return false
  const s = useScheduleStore.getState()
  if (s.cuedItem) {
    if (!takeCued(s.cuedItem, s.cuedIndex)) return false
  } else {
    // Nothing was cued from the schedule. Publish whatever Preview holds as
    // a one-off with no live item, so the strip stays empty.
    s.setLive(null, 0)
    useBroadcastStore.getState().take()
  }
  cueAfterTake(s.cuedItem)
  return true
}

/** When a Take last moved Preview on to the next row, and Preview's counter then. */
let movedOn: { at: number; rev: number } | null = null

/**
 * Whether Preview holds a row a Take put there too recently for the operator
 * to have looked at it. A double press of Take would otherwise air it.
 */
export function justMovedOn(): boolean {
  return (
    !!movedOn && movedOn.rev === currentPreviewRevision() && pressedAt() - movedOn.at < SETTLE_MS
  )
}
