/** The slides an item airs, in the looks it airs in. */
import type { ScheduleItem, ScheduleSlide } from "@/types"
import { slidesForItem } from "@/lib/schedule-slides"
import type { BroadcastTheme } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { visibleSlides } from "@/lib/presentation-migrate"

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

/** The id of a deck item's slide at `index`, or null for other items. */
export function deckSlideId(item: ScheduleItem | null, index: number): string | null {
  if (item?.kind !== "presentation") return null
  return slidesForItem(item)[index]?.slide?.id ?? null
}

/** The per-type theme kind for an item (media/presentation don't use one). */
export function themeKindOf(item: ScheduleItem): "scripture" | "song" | null {
  return item.kind === "scripture" ? "scripture" : item.kind === "song" ? "song" : null
}

/** The active scripture default theme. Passage reflow into slides uses it. */
export function scriptureTheme(): BroadcastTheme | undefined {
  const bs = useBroadcastStore.getState()
  return bs.themes.find((t) => t.id === bs.scriptureThemeId)
}

/** The active song default theme. Its slide settings decide a hymn's slides. */
export function songTheme(): BroadcastTheme | undefined {
  const bs = useBroadcastStore.getState()
  return bs.themes.find((t) => t.id === bs.songThemeId)
}

/**
 * An item's slides as they air now, with the scripture theme's reflow and the
 * song theme's title slide and line splits.
 */
export function itemSlides(item: ScheduleItem): ScheduleSlide[] {
  return slidesForItem(currentItem(item), scriptureTheme(), songTheme())
}

/**
 * A deck item as the library holds the deck now, so slides hidden or edited in
 * the Studio after the deck was scheduled air as saved. The item's own copy is
 * used only when the deck is no longer in the library.
 */
export function currentItem(item: ScheduleItem): ScheduleItem {
  if (item.kind !== "presentation") return item
  const deck = usePresentationStore.getState().items.find((p) => p.id === item.presentationId)
  if (!deck) return item
  return {
    ...item,
    title: deck.title,
    slides: visibleSlides(deck.slides),
    master: deck.master,
    size: deck.size,
  }
}
