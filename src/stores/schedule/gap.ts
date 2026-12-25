/** Where Next and Back go while the slide on screen is hidden in its deck. */
import type { ScheduleSlide, ScheduleItem } from "@/types"
import { usePresentationStore } from "@/stores/presentation-store"
import type { LiveGap } from "./state"

/**
 * The first id in `order` from `id` on, going `dir`, that `keep` holds. The
 * slide a gap names may go in a later save; this finds the one that took its
 * side of the gap.
 */
export function nearestKept(
  order: readonly string[],
  id: string | null,
  dir: 1 | -1,
  keep: ReadonlySet<string>,
): string | null {
  if (id === null) return null
  for (let i = order.indexOf(id); i >= 0 && i < order.length; i += dir) {
    if (keep.has(order[i]!)) return order[i]!
  }
  return keep.has(id) ? id : null
}

/**
 * The shown slide Back airs from a gap: the first shown slide from `before`
 * back through the deck's full order, or -1 when there is none.
 */
function shownBefore(
  order: readonly string[],
  slides: readonly ScheduleSlide[],
  before: string | null,
): number {
  const from = before === null ? -1 : order.indexOf(before)
  for (let i = from; i >= 0; i--) {
    const at = slides.findIndex((s) => s.slide?.id === order[i])
    if (at >= 0) return at
  }
  return -1
}

/**
 * The shown slide Next airs from a gap: the first shown slide after `before`
 * in the deck's full order, from the start when `before` is null. Past the
 * end it is `slides.length`.
 */
export function shownAfter(
  order: readonly string[],
  slides: readonly ScheduleSlide[],
  before: string | null,
): number {
  const from = before === null ? 0 : order.indexOf(before) + 1
  for (let i = from; i < order.length; i++) {
    const at = slides.findIndex((s) => s.slide?.id === order[i])
    if (at >= 0) return at
  }
  return slides.length
}

/**
 * Where Next or Back goes while the on-air slide is not shown: from the first
 * shown slide after the gap's edge, or the slide before the gap. Null when
 * there is no gap.
 */
export function gapTarget(
  item: ScheduleItem,
  gap: LiveGap | null,
  slides: readonly ScheduleSlide[],
  delta: number,
): number | null {
  if (!gap || item.kind !== "presentation") return null
  const deck = usePresentationStore.getState().items.find((p) => p.id === item.presentationId)
  // A deck no longer in the library airs from the item's copy, and its gap's
  // edge is a slide of that copy.
  const order = (deck?.slides ?? item.slides).map((x) => x.id)
  return delta > 0
    ? shownAfter(order, slides, gap.before) + delta - 1
    : shownBefore(order, slides, gap.before) + delta + 1
}
