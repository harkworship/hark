import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import type {
  ScheduleItem,
  ScheduleSlide,
  ScheduleSource,
  ScriptureScheduleItem,
  SongScheduleItem,
  MediaScheduleItem,
  PresentationScheduleItem,
  Song,
  Verse,
  MediaItem,
  Presentation,
  Slide,
} from "@/types"
import { slidesForItem } from "@/lib/schedule-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { BroadcastTheme } from "@/types/broadcast"
import { pairSections, type HymnDisplayMode } from "@/lib/hymn-pairing"
import { visibleSlides } from "@/lib/presentation-migrate"
import { notify } from "@/engine/notify"
import { usePresentationStore, writeBeforeLibrary } from "@/stores/presentation-store"

/**
 * Where an on-air slide the deck no longer shows was: the id of the deck slide
 * before it, or null when it was first. Next airs the first shown slide after
 * `before` in the deck as it is now, so a slide added after the gap airs too.
 */
export interface LiveGap {
  before: string | null
}

interface ScheduleState {
  items: ScheduleItem[]
  /** Schedule row the operator has opened/highlighted. */
  activeItemId: string | null
  /** ID of an item being flash-highlighted (e.g. duplicate add). */
  highlightedId: string | null

  /**
   * Cued and live hold item objects, not schedule ids, so content opened
   * outside the schedule (a hymn from the library, say) can be cued, taken live
   * and show its slides in the strip. Such an item is ephemeral and is not in
   * `items`.
   */
  cuedItem: ScheduleItem | null
  cuedIndex: number
  liveItem: ScheduleItem | null
  liveSlideIndex: number
  /**
   * The id of the deck slide that went on air, or null for other items. It is
   * kept apart from `liveSlideIndex`, the cursor that Next steps from. When the
   * on-air slide is hidden in the Studio the cursor moves to the slide before
   * the gap, but this still names the slide Program shows.
   */
  liveSlideId: string | null
  /**
   * Where the on-air slide was, while the deck no longer shows it: the id of
   * the slide before it in the deck. Later saves keep it pointing at a slide
   * still in the deck, so Next and Back step from the real neighbours. Null
   * while the on-air slide is shown.
   */
  liveGap: LiveGap | null

  // Pure setters
  addScripture: (
    verses: Verse[],
    reference: string,
    opts?: { source?: ScheduleSource; confidence?: number; isChapterOnly?: boolean },
  ) => void
  /** A song already in the schedule is skipped, unless `again` asks for a second copy. */
  addSong: (
    song: Song,
    opts?: { source?: ScheduleSource; confidence?: number; again?: boolean } & SongDisplayOpts,
  ) => void
  addMedia: (media: MediaItem, opts?: { source?: ScheduleSource }) => void
  addPresentation: (presentation: Presentation, opts?: { source?: ScheduleSource }) => void
  removeItem: (id: string) => void
  reorderItems: (fromIndex: number, toIndex: number) => void
  clearSchedule: () => void
  flashItem: (id: string) => void
  setActiveItem: (id: string | null) => void
  setCued: (item: ScheduleItem | null, index: number) => void
  setLive: (item: ScheduleItem | null, slideIndex: number) => void

  /** Find a scripture item by book+chapter+verse. Returns index or -1. */
  findDuplicateScripture: (bookNumber: number, chapter: number, verse: number) => number
  /** Refine a chapter-only scripture item in place when the verse is resolved. */
  updateEarlyRef: (
    bookNumber: number,
    chapter: number,
    verse: number,
    reference: string,
    verseText: string,
  ) => boolean
  /** Replace a presentation item's slides/title in place (summary re-present). Returns false when no item carries that presentationId. */
  updatePresentationItem: (presentationId: string, slides: Slide[], title: string) => boolean
}

/**
 * Bilingual display options the caller passes when adding or cueing a song.
 * They come in as arguments so `schedule-store` never imports `song-store`,
 * which keeps the store imports acyclic. `use-songs.present` (cueSong) and the
 * songs-tab Add button (addSong) read `displayMode` and `familySibling` from
 * the song store and pass them here. Schedule-strip drag-drop leaves them out,
 * which means "primary".
 */
export interface SongDisplayOpts {
  displayMode?: HymnDisplayMode
  sibling?: Song | null
}

/** Cue only these sections of the song, by index, as one item. */
type CueSongOpts = SongDisplayOpts & { only?: number[] }

let flashTimer: ReturnType<typeof setTimeout> | null = null

export const useScheduleStore = create<ScheduleState>((set, get) => ({
  items: [],
  activeItemId: null,
  highlightedId: null,
  cuedItem: null,
  cuedIndex: 0,
  liveItem: null,
  liveSlideIndex: 0,
  liveSlideId: null,
  liveGap: null,

  addScripture: (verses, reference, opts) =>
    set((state) => {
      if (verses.length === 0) return state
      const first = verses[0]
      const last = verses[verses.length - 1]
      const dup = state.items.some(
        (i) =>
          i.kind === "scripture" &&
          i.verses[0]?.book_number === first.book_number &&
          i.verses[0]?.chapter === first.chapter &&
          i.verses[0]?.verse === first.verse &&
          i.verses[i.verses.length - 1]?.verse === last.verse,
      )
      if (dup) return state
      const item: ScheduleItem = {
        kind: "scripture",
        id: crypto.randomUUID(),
        verses,
        reference,
        source: opts?.source ?? "manual",
        confidence: opts?.confidence ?? 1,
        isChapterOnly: opts?.isChapterOnly,
        addedAt: Date.now(),
      }
      return { items: [...state.items, item] }
    }),

  addSong: (song, opts) =>
    set((state) => {
      const dup = state.items.some(
        (i) =>
          i.kind === "song" && i.songId === song.id && (i.hymnalSlug ?? "sda") === song.hymnalSlug,
      )
      if (dup && !opts?.again) return state
      const item: ScheduleItem = {
        kind: "song",
        id: crypto.randomUUID(),
        songId: song.id,
        hymnalSlug: song.hymnalSlug,
        number: song.number,
        title: song.title,
        sections: song.sections,
        ...bilingualSnapshot(song, opts),
        source: opts?.source ?? "manual",
        confidence: opts?.confidence ?? 1,
        addedAt: Date.now(),
      }
      return { items: [...state.items, item] }
    }),

  addMedia: (media, opts) =>
    set((state) => {
      const dup = state.items.some((i) => i.kind === "media" && i.media.id === media.id)
      if (dup) return state
      const item: ScheduleItem = {
        kind: "media",
        id: crypto.randomUUID(),
        media,
        source: opts?.source ?? "manual",
        confidence: 1,
        addedAt: Date.now(),
      }
      return { items: [...state.items, item] }
    }),

  addPresentation: (presentation, opts) =>
    set((state) => {
      const dup = state.items.some(
        (i) => i.kind === "presentation" && i.presentationId === presentation.id,
      )
      if (dup) return state
      const item: ScheduleItem = {
        kind: "presentation",
        id: crypto.randomUUID(),
        presentationId: presentation.id,
        title: presentation.title,
        slides: visibleSlides(presentation.slides),
        master: presentation.master,
        source: opts?.source ?? "manual",
        confidence: 1,
        addedAt: Date.now(),
      }
      return { items: [...state.items, item] }
    }),

  removeItem: (id) =>
    set((state) => ({
      items: state.items.filter((i) => i.id !== id),
      activeItemId: state.activeItemId === id ? null : state.activeItemId,
      liveItem: state.liveItem?.id === id ? null : state.liveItem,
      liveGap: state.liveItem?.id === id ? null : state.liveGap,
      cuedItem: state.cuedItem?.id === id ? null : state.cuedItem,
    })),

  reorderItems: (fromIndex, toIndex) =>
    set((state) => {
      const items = [...state.items]
      const [moved] = items.splice(fromIndex, 1)
      items.splice(toIndex, 0, moved)
      return { items }
    }),

  clearSchedule: () => set({ items: [], activeItemId: null, cuedItem: null, cuedIndex: 0 }),

  flashItem: (id) => {
    if (flashTimer) clearTimeout(flashTimer)
    set({ highlightedId: id })
    flashTimer = setTimeout(() => set({ highlightedId: null }), 1500)
  },

  setActiveItem: (activeItemId) => set({ activeItemId }),
  setCued: (cuedItem, cuedIndex) => set({ cuedItem, cuedIndex }),
  setLive: (liveItem, liveSlideIndex) =>
    set({
      liveItem,
      liveSlideIndex,
      liveSlideId: deckSlideId(liveItem, liveSlideIndex),
      liveGap: null,
    }),

  findDuplicateScripture: (bookNumber, chapter, verse) =>
    get().items.findIndex(
      (i) =>
        i.kind === "scripture" &&
        i.verses.some(
          (v) => v.book_number === bookNumber && v.chapter === chapter && v.verse === verse,
        ),
    ),

  updateEarlyRef: (bookNumber, chapter, verse, reference, verseText) => {
    let found = false
    set((state) => {
      const matches = (i: ScheduleItem, sameChapter: boolean) =>
        i.kind === "scripture" &&
        i.isChapterOnly &&
        i.verses[0]?.book_number === bookNumber &&
        (!sameChapter || i.verses[0]?.chapter === chapter)

      let idx = state.items.findIndex((i) => matches(i, true))
      if (idx === -1) idx = state.items.findIndex((i) => matches(i, false))
      if (idx === -1) return state

      const item = state.items[idx]
      if (item.kind !== "scripture" || !item.verses[0]) return state

      found = true
      const items = [...state.items]
      items[idx] = {
        ...item,
        verses: [{ ...item.verses[0], verse, text: verseText }],
        reference,
        isChapterOnly: false,
      }
      return { items }
    })
    return found
  },

  updatePresentationItem: (presentationId, slides, title) => {
    let found = false
    set((state) => {
      const idx = state.items.findIndex(
        (i) => i.kind === "presentation" && i.presentationId === presentationId,
      )
      if (idx === -1) return state

      found = true
      const item = state.items[idx]
      const items = [...state.items]
      const updated = { ...item, slides, title }
      items[idx] = updated

      // Refresh the live/cued references if they point at this same deck so a
      // live summary picks up the new slides on the next strip rebuild.
      const sameDeck = (i: ScheduleItem | null) =>
        i?.kind === "presentation" && i.presentationId === presentationId
      return {
        items,
        liveItem: sameDeck(state.liveItem) ? { ...state.liveItem!, slides, title } : state.liveItem,
        cuedItem: sameDeck(state.cuedItem) ? { ...state.cuedItem!, slides, title } : state.cuedItem,
      }
    })
    return found
  },
}))

// Ephemeral item builders, for content cued from outside the schedule.

function verseItem(verse: Verse, reference: string): ScriptureScheduleItem {
  return {
    kind: "scripture",
    id: `v-${verse.book_number}-${verse.chapter}-${verse.verse}`,
    verses: [verse],
    reference,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

function passageItem(verses: Verse[], reference: string): ScriptureScheduleItem {
  const first = verses[0]
  return {
    kind: "scripture",
    id: `vp-${first?.book_number}-${first?.chapter}-${first?.verse}-${verses.length}`,
    verses,
    reference,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

/**
 * The bilingual fields to spread onto a song schedule item, computed once from
 * the caller's display opts. For "primary", or when there is no sibling, the
 * spread is empty and the item has no `displayMode`, `pairedSections` or
 * `pairedLabel` keys. For "secondary" and "both" we snapshot the ordinal
 * pairing now. The live output never re-fetches the sibling, so deleting it
 * later is safe.
 */
function bilingualSnapshot(
  song: Song,
  opts?: SongDisplayOpts,
): Pick<SongScheduleItem, "displayMode" | "pairedSections" | "pairedLabel"> {
  const mode = opts?.displayMode ?? "primary"
  const sibling = opts?.sibling ?? null
  if (mode === "primary" || !sibling) return {}
  return {
    displayMode: mode,
    pairedSections: pairSections(song.sections, sibling.sections).map((p) => p.paired),
    pairedLabel: sibling.collection,
  }
}

function songItem(song: Song, opts?: CueSongOpts): SongScheduleItem {
  const snapshot = bilingualSnapshot(song, opts)
  // Pair on the whole song first, so a chosen few stanzas keep their own translation.
  const only = opts?.only
  const keep = <T>(list: T[]) => (only ? list.filter((_, i) => only.includes(i)) : list)
  return {
    kind: "song",
    id: only
      ? `s-${song.hymnalSlug}-${song.id}-${only.join(".")}`
      : `s-${song.hymnalSlug}-${song.id}`,
    songId: song.id,
    hymnalSlug: song.hymnalSlug,
    number: song.number,
    title: song.title,
    sections: keep(song.sections),
    ...snapshot,
    ...(snapshot.pairedSections && { pairedSections: keep(snapshot.pairedSections) }),
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

function mediaItem(media: MediaItem): MediaScheduleItem {
  return {
    kind: "media",
    id: `m-${media.id}`,
    media,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

function presentationItem(p: Presentation): PresentationScheduleItem {
  return {
    kind: "presentation",
    id: `p-${p.id}`,
    presentationId: p.id,
    title: p.title,
    slides: visibleSlides(p.slides),
    master: p.master,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi))

/** The id of a deck item's slide at `index`, or null for other items. */
function deckSlideId(item: ScheduleItem | null, index: number): string | null {
  if (item?.kind !== "presentation") return null
  return slidesForItem(item)[index]?.slide?.id ?? null
}

// Action helpers that drive both the schedule and broadcast stores.

/** The per-type theme kind for an item (media/presentation don't use one). */
function themeKindOf(item: ScheduleItem): "scripture" | "song" | null {
  return item.kind === "scripture" ? "scripture" : item.kind === "song" ? "song" : null
}

/** The active scripture default theme. Passage reflow into slides uses it. */
function scriptureTheme(): BroadcastTheme | undefined {
  const bs = useBroadcastStore.getState()
  return bs.themes.find((t) => t.id === bs.scriptureThemeId)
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
  return { ...item, title: deck.title, slides: visibleSlides(deck.slides), master: deck.master }
}

/**
 * The first id in `order` from `id` on, going `dir`, that `keep` holds. The
 * slide a gap names may go in a later save; this finds the one that took its
 * side of the gap.
 */
function nearestKept(
  order: readonly string[],
  id: string | null,
  dir: 1 | -1,
  keep: ReadonlySet<string>,
): string | null {
  if (id === null) return null
  for (let i = order.indexOf(id); i >= 0 && i < order.length; i += dir) {
    if (keep.has(order[i])) return order[i]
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
function shownAfter(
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
 * Where Next or Back goes while the on-air slide is not shown: from the first
 * shown slide after the gap's edge, or the slide before the gap. Null when
 * there is no gap.
 */
function gapTarget(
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

/** Slides of an item as it airs now. */
function liveSlidesOf(item: ScheduleItem) {
  return slidesForItem(currentItem(item), scriptureTheme())
}

/**
 * Whether Next (1) or Back (-1) airs another slide of the live item from the
 * open gap, the way `liveAdvance` picks it. False when no gap is open.
 */
export function gapStepsInItem(
  s: { liveItem: ScheduleItem | null; liveGap: LiveGap | null },
  delta: 1 | -1,
): boolean {
  if (!s.liveItem || !s.liveGap) return false
  const slides = liveSlidesOf(s.liveItem)
  const target = gapTarget(s.liveItem, s.liveGap, slides, delta)
  return target !== null && target >= 0 && target < slides.length
}

/**
 * The nearest schedule item after (`dir` 1) or before (`dir` -1) index `from`
 * that has a slide to show. A deck with every slide hidden is passed over.
 */
export function neighborWithSlides(
  items: readonly ScheduleItem[],
  from: number,
  dir: 1 | -1,
): { item: ScheduleItem; slides: ScheduleSlide[] } | null {
  for (let i = from + dir; i >= 0 && i < items.length; i += dir) {
    const slides = liveSlidesOf(items[i])
    if (slides.length > 0) return { item: items[i], slides }
  }
  return null
}

/**
 * Say why a deck shows nothing. A deck always keeps one slide, so a deck with
 * no slides to show has every slide hidden.
 */
function sayNothingToShow(item: ScheduleItem, slides: unknown[]): void {
  if (item.kind !== "presentation" || slides.length > 0) return
  notify.warn(`Nothing to show from ${item.title}`, {
    id: "deck-all-hidden",
    detail: "Every slide is hidden. Show a slide in the Studio to present it.",
  })
}

/** Cue an item's slide into Preview on single click. Nothing airs. */
function cueItem(scheduled: ScheduleItem, index: number): void {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  useScheduleStore.getState().setCued(item, index)
  useBroadcastStore
    .getState()
    .setPreview(
      slide?.render ?? null,
      slide?.media ?? null,
      slide?.slide ?? null,
      themeKindOf(item),
    )
}

/** Move the live program to a slide of the live item. The strip and ↑/↓ keys use this. */
function liveGoto(scheduled: ScheduleItem, index: number): void {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  if (!slide) return
  useScheduleStore.getState().setLive(item, index)
  useBroadcastStore
    .getState()
    .setProgram(slide.render, slide.media ?? null, slide.slide ?? null, themeKindOf(item))
}

type ProgramState = ReturnType<typeof useBroadcastStore.getState>

/** Whether Preview holds anything to take. An empty Preview never airs black. */
function hasPreview(s: ProgramState): boolean {
  return s.preview !== null || s.previewMedia !== null || s.previewSlide !== null
}

/**
 * Whether Program is showing `item` right now. Black, Clear and a countdown
 * keep the live item as the strip's cursor but take it off air, so the red
 * on-air markers follow this and not `liveItem` alone. `gapSlideId` is the
 * on-air slide while a gap is open: the deck no longer shows it, but it is
 * still on air.
 */
export function programShows(
  s: ProgramState,
  item: ScheduleItem | null,
  gapSlideId: string | null = null,
): boolean {
  if (!item || s.programCountdown) return false
  if (item.kind === "media") return s.programMedia?.id === item.media.id
  if (item.kind === "presentation") {
    const id = s.programSlide?.id
    return !!id && (id === gapSlideId || item.slides.some((slide) => slide.id === id))
  }
  return !!s.program && !s.programSlide && !s.programMedia && s.programKind === themeKindOf(item)
}

/** True while the live item is on the output. */
export function useLiveOnAir(): boolean {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  return useBroadcastStore((s) => programShows(s, liveItem, gapSlideId))
}

export const scheduleActions = {
  /** Cue a Bible verse into Preview. */
  cueVerse: (verse: Verse, reference: string) => cueItem(verseItem(verse, reference), 0),
  /** Cue a multi-verse passage into Preview (slide 0 of its reflow). */
  cuePassage: (verses: Verse[], reference: string) => cueItem(passageItem(verses, reference), 0),
  /**
   * Cue a song's stanza into Preview. `opts` carries the bilingual display mode
   * and sibling, so the cued snapshot drives Preview and, on Take, Program
   * through `slidesForItem`. Preview needs no separate override.
   */
  cueSong: (song: Song, index: number, opts?: CueSongOpts) => cueItem(songItem(song, opts), index),
  /** Cue an image/video into Preview. */
  cueMedia: (media: MediaItem) => cueItem(mediaItem(media), 0),
  /** Cue a presentation's slide into Preview. */
  cuePresentation: (presentation: Presentation, index: number) =>
    cueItem(presentationItem(presentation), index),

  /** Single-click a schedule item to cue it into Preview. */
  selectItem: (id: string) => {
    const s = useScheduleStore.getState()
    const item = s.items.find((i) => i.id === id)
    if (!item) return
    s.setActiveItem(id)
    cueItem(item, 0)
  },
  /** Double-click a schedule item to cue it and take it live. */
  takeItem: (id: string) => {
    scheduleActions.selectItem(id)
    scheduleActions.commitLive()
  },

  /** Click a slide in the strip to move the live program to it. */
  selectSlide: (index: number) => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem) liveGoto(liveItem, index)
  },
  nextSlide: () => scheduleActions.liveAdvance(1),
  prevSlide: () => scheduleActions.liveAdvance(-1),
  firstSlide: () => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem) liveGoto(liveItem, 0)
  },
  lastSlide: () => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem) liveGoto(liveItem, liveSlidesOf(liveItem).length - 1)
  },

  nextItem: () => {
    const s = useScheduleStore.getState()
    if (s.items.length === 0) return
    const cur = s.items.findIndex((i) => i.id === s.activeItemId)
    const next = s.items[clamp(cur + 1, 0, s.items.length - 1)]
    if (next) scheduleActions.selectItem(next.id)
  },
  prevItem: () => {
    const s = useScheduleStore.getState()
    if (s.items.length === 0) return
    const cur = s.items.findIndex((i) => i.id === s.activeItemId)
    const prev = s.items[clamp(cur - 1, 0, s.items.length - 1)]
    if (prev) scheduleActions.selectItem(prev.id)
  },

  /** Send the cued item to the live program. It becomes the live item. */
  commitLive: () => {
    const s = useScheduleStore.getState()
    if (s.cuedItem) {
      liveGoto(s.cuedItem, s.cuedIndex)
    } else if (hasPreview(useBroadcastStore.getState())) {
      // Nothing was cued from the schedule. Publish whatever Preview holds as
      // a one-off with no live item, so the strip stays empty.
      s.setLive(null, 0)
      useBroadcastStore.getState().take()
    }
  },

  /**
   * Advance the live program without touching Preview. Steps within the live
   * item. Stepping past its last or first slide moves to the next or previous
   * schedule item that has a slide to show, but only when the live item is in
   * the schedule.
   */
  liveAdvance: (delta: number) => {
    // Consume the live slide's click builds before moving slides. This sits
    // before the liveItem check so it works for ephemeral takes too.
    if (useBroadcastStore.getState().stepProgramBuild(delta > 0 ? 1 : -1)) return
    const s = useScheduleStore.getState()
    if (!s.liveItem) return
    const slides = liveSlidesOf(s.liveItem)
    const target = gapTarget(s.liveItem, s.liveGap, slides, delta) ?? s.liveSlideIndex + delta
    if (target >= 0 && target < slides.length) {
      liveGoto(s.liveItem, target)
      return
    }
    const idx = s.items.findIndex((i) => i.id === s.liveItem?.id)
    if (idx === -1) return // ephemeral live item, no cross-item advance
    const dir = delta > 0 ? 1 : -1
    const neighbor = neighborWithSlides(s.items, idx, dir)
    if (neighbor) liveGoto(neighbor.item, dir > 0 ? 0 : neighbor.slides.length - 1)
  },
}

// The service plan persists through tauri-plugin-store. Only `items` is saved.
// The live and cued cursors start clear so nothing airs when the app opens.

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
/** The schedule's last write. It resolves true once that write reached the disk. */
let pendingSave: Promise<boolean> = Promise.resolve(true)
/** True when the last write failed, so the next flush writes again. */
let scheduleUnsaved = false
const SAVE_DEBOUNCE_MS = 500

async function getScheduleStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load("schedule.json", { autoSave: false, defaults: {} })
  }
  return tauriStore
}

/**
 * Coerce persisted schedule items to the current shape. Scripture items saved
 * before the passage model have a single `verse: Verse`, but the app needs
 * `verses: Verse[]`. Without this, `item.verses` is undefined, the first render
 * throws and the app white-screens. Migrating on hydrate also re-persists the
 * fixed shape, so the data heals itself.
 */
export function migrateScheduleItems(items: readonly unknown[]): ScheduleItem[] {
  return items.map((raw) => {
    const item = raw as Record<string, unknown>
    if (item?.kind === "scripture" && !Array.isArray(item.verses)) {
      const legacyVerse = item.verse as Verse | undefined
      const next = { ...item }
      delete next.verse
      next.verses = legacyVerse ? [legacyVerse] : []
      return next as unknown as ScheduleItem
    }
    // Back-fill hymnalSlug on legacy song items created before multi-hymnal
    // support. All built-in songs shipped before that feature were SDA Hymnal.
    if (item?.kind === "song" && typeof item.hymnalSlug !== "string") {
      return { ...item, hymnalSlug: "sda" } as unknown as ScheduleItem
    }
    return raw as ScheduleItem
  })
}

export function hydrateSchedule(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getScheduleStore()
      const items = (await store.get("items")) as unknown[] | undefined
      if (items && Array.isArray(items) && items.length > 0) {
        useScheduleStore.setState({ items: migrateScheduleItems(items) })
      }
      useScheduleStore.subscribe((state, prev) => {
        if (state.items === prev.items) return
        if (saveTimer) clearTimeout(saveTimer)
        saveTimer = setTimeout(writeSchedule, SAVE_DEBOUNCE_MS)
      })
      // A row keeps its deck's last saved copy for when the deck leaves the
      // library, so that copy reaches the disk before the library does.
      writeBeforeLibrary(flushSchedule)
    } catch {
      console.warn("[schedule] Failed to load persisted schedule, using empty")
    }
  })()
  return hydrationPromise
}

function writeSchedule(): Promise<boolean> {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  pendingSave = pendingSave.then(() => persistSchedule(useScheduleStore.getState().items))
  return pendingSave
}

/**
 * Write the schedule now instead of after the pause, and wait for it. Resolves
 * false if the write failed.
 */
export function flushSchedule(): Promise<boolean> {
  return saveTimer || scheduleUnsaved ? writeSchedule() : pendingSave
}

async function persistSchedule(items: ScheduleItem[]): Promise<boolean> {
  try {
    const store = await getScheduleStore()
    await store.set("items", items)
    await store.save()
    scheduleUnsaved = false
    return true
  } catch {
    console.warn("[schedule] Failed to persist schedule")
    scheduleUnsaved = true
    return false
  }
}
