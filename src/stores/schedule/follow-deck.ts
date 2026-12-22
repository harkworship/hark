/** Keeps a deck's place while its slides change in the Studio. */
import type { ScheduleItem, Presentation } from "@/types"
import { slidesForItem } from "@/lib/schedule-slides"
import { usePresentationStore } from "@/stores/presentation-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { LiveGap } from "./state"
import { nearestKept, shownAfter } from "./gap"
import { deckSlideId, currentItem, clamp } from "./slides"
import { useScheduleStore } from "./store"
import { programSourceKey } from "./on-screen"

/**
 * The item and cursor after its deck changed in the library, or null when the
 * item is not a deck or its deck did not change. The cursor follows `anchor`,
 * then the slide at the cursor, to its new place. When neither is shown any
 * more, `gap` names the slide before where it was, and the cursor sits just
 * before the first shown slide after that (-1 at the start), so Next airs it.
 * `kept` is then false.
 */
function followDeck(
  item: ScheduleItem | null,
  index: number,
  decks: readonly Presentation[],
  before: readonly Presentation[],
  anchor: string | null = null,
  oldGap: LiveGap | null = null,
): { item: ScheduleItem; index: number; kept: boolean; gap: LiveGap | null } | null {
  if (item?.kind !== "presentation") return null
  const deck = decks.find((p) => p.id === item.presentationId)
  const old = before.find((p) => p.id === item.presentationId)
  if (!deck && old && oldGap) {
    // The deck left the library, so the item airs from its copy, which holds
    // only shown slides. The gap's edge moves to the nearest of those before it.
    const shown = item.slides
    const keep = new Set(shown.map((x) => x.id))
    const was = old.slides.map((x) => x.id)
    const gap = { before: nearestKept(was, oldGap.before, -1, keep) }
    const order = shown.map((x) => x.id)
    const slides = slidesForItem(item)
    return { item, index: shownAfter(order, slides, gap.before) - 1, kept: false, gap }
  }
  if (!deck || deck === old) return null
  const slideId = deckSlideId(item, index)
  const next = currentItem(item)
  const slides = slidesForItem(next)
  const at = (id: string | null) => (id ? slides.findIndex((s) => s.slide?.id === id) : -1)
  // While a gap is open the slide at the cursor is not on air, so only the
  // on-air slide is followed.
  const moved = at(anchor) >= 0 ? at(anchor) : oldGap ? -1 : at(slideId)
  if (moved >= 0) return { item: next, index: moved, kept: true, gap: null }
  // The gap, read from the deck that still holds the lost slide: the new one
  // if it was hidden, the old one if it was deleted. A gap from an earlier
  // save is carried over, its edge moved to a slide this deck still has.
  const lost = anchor ?? slideId
  const now = deck.slides.map((x) => x.id)
  const was = old?.slides.map((x) => x.id) ?? []
  const keep = new Set(now)
  const edge = (order: string[], i: number) => nearestKept(order, order[i - 1] ?? null, -1, keep)
  let gap: LiveGap | null = null
  if (lost !== null && now.includes(lost)) {
    gap = { before: edge(now, now.indexOf(lost)) }
  } else if (lost !== null && was.includes(lost)) {
    gap = { before: edge(was, was.indexOf(lost)) }
  } else if (oldGap) {
    gap = { before: nearestKept(was, oldGap.before, -1, keep) }
  }
  if (!gap) return { item: next, index: clamp(index - 1, -1, slides.length - 1), kept: false, gap }
  return { item: next, index: shownAfter(now, slides, gap.before) - 1, kept: false, gap }
}

/**
 * The schedule rows with each deck saved since `before` copied in, or null
 * when no row's deck changed. A row keeps this copy for when its deck leaves
 * the library, so it airs the deck as last saved.
 */
function followRows(
  items: readonly ScheduleItem[],
  decks: readonly Presentation[],
  before: readonly Presentation[],
): ScheduleItem[] | null {
  let changed = false
  const next = items.map((item) => {
    if (item.kind !== "presentation") return item
    const deck = decks.find((p) => p.id === item.presentationId)
    if (!deck || deck === before.find((p) => p.id === item.presentationId)) return item
    changed = true
    return currentItem(item)
  })
  return changed ? next : null
}

/**
 * Keep the schedule rows and the live and cued decks as the library holds
 * them. When the Studio saves a deck that is live or cued, the strip, the
 * Program count and a click on a tile all use the saved slides, so the tile
 * clicked is the slide that airs.
 *
 * The live cursor returns to the on-air slide when that slide is shown again.
 * The cue moves with its slide and Preview shows the saved slide. When the
 * cued slide is hidden or deleted, the cue and Preview both clear, so Take
 * cannot air a slide the operator is not looking at.
 */
export function startDeckFollow(): () => void {
  return usePresentationStore.subscribe((s, prev) => {
    if (s.items === prev.items) return
    const st = useScheduleStore.getState()
    const live = followDeck(
      st.liveItem,
      st.liveSlideIndex,
      s.items,
      prev.items,
      st.liveSlideId,
      st.liveGap,
    )
    const cued = followDeck(st.cuedItem, st.cuedIndex, s.items, prev.items)
    const items = followRows(st.items, s.items, prev.items)
    if (!live && !cued && !items) return
    useScheduleStore.setState({
      ...(items && { items }),
      ...(live && { liveItem: live.item, liveSlideIndex: live.index, liveGap: live.gap }),
      ...(cued &&
        (cued.kept
          ? { cuedItem: cued.item, cuedIndex: cued.index }
          : { cuedItem: null, cuedIndex: 0 })),
    })
    if (live && st.liveItem) rekeyProgramSource(st.liveItem, st.liveSlideIndex, live)
    if (!cued) return
    // Preview follows the cue only while it still shows the cued slide.
    const bs = useBroadcastStore.getState()
    const cuedId = deckSlideId(st.cuedItem, st.cuedIndex)
    if (!cuedId || bs.previewSlide?.id !== cuedId) return
    const slide = cued.kept ? slidesForItem(cued.item)[cued.index] : undefined
    if (slide) bs.setPreview(slide.render, null, slide.slide ?? null, null)
    else bs.setPreview(null)
  })
}

/**
 * A deck edit changes the live item's content revision and the live slide's
 * index, so the key Program kept no longer names what is on air. Re-key it
 * while the same slide is still on air, or Program would read as stale and the
 * row and tile would lose their red. Black's held key follows when it named
 * the old live slide.
 */
function rekeyProgramSource(
  before: ScheduleItem,
  beforeIndex: number,
  live: { item: ScheduleItem; index: number; gap: LiveGap | null },
) {
  const bs = useBroadcastStore.getState()
  const oldKey = programSourceKey(before, beforeIndex)
  const newKey = programSourceKey(live.item, live.index)
  if (oldKey === newKey) return
  const patch: { programSource?: string; preBlackSource?: string } = {}
  const onAirId = bs.programSlide?.id
  if (
    !live.gap &&
    bs.programSource?.startsWith(`${live.item.id}|`) &&
    onAirId !== undefined &&
    onAirId === deckSlideId(live.item, live.index)
  ) {
    patch.programSource = newKey
  }
  if (bs.programSource === null && bs.preBlackSource === oldKey && !live.gap) {
    patch.preBlackSource = newKey
  }
  if (Object.keys(patch).length > 0) useBroadcastStore.setState(patch)
}
