import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { openStore, saveOrReport } from "@/lib/saved-store"
import {
  arrayOf,
  isMaster,
  isObject,
  isSlide,
  withMasterDefaults,
  withSavedVolume,
} from "@/lib/saved-shape"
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
import { songSlideRules } from "@/lib/song-slides"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { BroadcastTheme, VerseRenderData, VerseSegment } from "@/types/broadcast"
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
  /**
   * Refine a chapter-only scripture item in place when the verse is resolved.
   * `resolved` is the loaded verse. Its translation is stored with its text, so
   * the label always names the translation the words are in.
   */
  updateEarlyRef: (
    bookNumber: number,
    chapter: number,
    verse: number,
    reference: string,
    resolved: Pick<Verse, "text" | "translation_id">,
  ) => boolean
  /**
   * Replace a presentation item's slides and title in place (summary
   * re-present). The live item keeps its slides until the next Take, unless
   * `live` is set, as after a PowerPoint re-render, where the same slides
   * have new images and Program must follow. Returns false when no item
   * carries that presentationId.
   */
  updatePresentationItem: (
    presentationId: string,
    slides: Slide[],
    title: string,
    live?: boolean,
  ) => boolean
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

  updateEarlyRef: (bookNumber, chapter, verse, reference, resolved) => {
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
        verses: [
          {
            ...item.verses[0],
            // The book-only match may be another chapter: "Romans 8", then "Romans 12:1".
            chapter,
            verse,
            text: resolved.text,
            translation_id: resolved.translation_id,
          },
        ],
        reference,
        isChapterOnly: false,
      }
      return { items }
    })
    return found
  },

  updatePresentationItem: (presentationId, slides, title, live = false) => {
    let found = false
    set((state) => {
      // A cued copy of this deck picks up the new slides, even a one-off cue
      // from the library that is outside the schedule. The live item is left
      // alone unless `live` is set: it is what Program shows, and that
      // changes only on Take.
      const sameDeck = (i: ScheduleItem | null) =>
        i?.kind === "presentation" && i.presentationId === presentationId
      const liveItem =
        live && sameDeck(state.liveItem) ? { ...state.liveItem!, slides, title } : state.liveItem
      const cuedItem = sameDeck(state.cuedItem)
        ? { ...state.cuedItem!, slides, title }
        : state.cuedItem

      const idx = state.items.findIndex(sameDeck)
      if (idx === -1) return { liveItem, cuedItem }
      found = true
      const items = [...state.items]
      items[idx] = { ...state.items[idx], slides, title } as ScheduleItem
      return { items, liveItem, cuedItem }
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

/**
 * The slides an open song cues, in the order Next steps through them. The
 * Songs panel lists these, so a click cues the slide it shows. Without a
 * theme, the active song theme decides the title slide and line splits.
 */
export function songSlides(
  song: Song,
  opts?: SongDisplayOpts,
  theme: BroadcastTheme | null | undefined = songTheme(),
): ScheduleSlide[] {
  return slidesForItem(songItem(song, opts), undefined, theme)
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

/** The active song default theme. Its slide settings decide a hymn's slides. */
function songTheme(): BroadcastTheme | undefined {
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

/** The song default theme in a broadcast store state. */
function songThemeIn(s: ReturnType<typeof useBroadcastStore.getState>) {
  return s.themes.find((t) => t.id === s.songThemeId)
}

/**
 * Where a hymn's cursor goes when its slide settings change. The slide keeps
 * its section and part when the new slides have it. Otherwise it goes to the
 * first slide of its section. The title slide goes to the new title slide, or
 * to the first slide when there is none.
 */
function followSong(
  item: ScheduleItem | null,
  index: number,
  before: BroadcastTheme | undefined,
  after: BroadcastTheme | undefined,
): { index: number; was: ScheduleSlide; now: ScheduleSlide | undefined } | null {
  if (item?.kind !== "song") return null
  const was = slidesForItem(item, undefined, before)[index]
  if (!was) return null
  const slides = slidesForItem(item, undefined, after)
  const same = slides.findIndex((x) => x.id === was.id)
  const section = slides.findIndex((x) => x.section === was.section)
  const to = same >= 0 ? same : section >= 0 ? section : 0
  return { index: to, was, now: slides[to] }
}

/** Whether Preview shows these words: the same reference, lines and slide. */
function previewShows(
  preview: VerseRenderData | null,
  render: VerseRenderData | null | undefined,
): boolean {
  return !!preview && !!render && JSON.stringify(preview) === JSON.stringify(render)
}

/**
 * Keep a live or cued hymn's place when the song theme's slide settings
 * change, such as a save in the Song designer. The live and cued index point
 * at the same words in the new slides, so Next airs what follows them.
 */
export function startSongFollow(): () => void {
  return useBroadcastStore.subscribe((s, prev) => {
    if (s.themes === prev.themes && s.songThemeId === prev.songThemeId) return
    const before = songThemeIn(prev)
    const after = songThemeIn(s)
    const a = songSlideRules(before)
    const b = songSlideRules(after)
    if (a.titleSlide === b.titleSlide && a.linesPerSlide === b.linesPerSlide) return
    const st = useScheduleStore.getState()
    const live = followSong(st.liveItem, st.liveSlideIndex, before, after)
    const cued = followSong(st.cuedItem, st.cuedIndex, before, after)
    if (live === null && cued === null) return
    useScheduleStore.setState({
      ...(live !== null && { liveSlideIndex: live.index }),
      ...(cued !== null && { cuedIndex: cued.index }),
    })
    // Preview follows the cue while it still shows the cued slide, so Take
    // airs the words Preview shows.
    const bs = useBroadcastStore.getState()
    if (cued?.now && previewShows(bs.preview, cued.was.render)) {
      bs.setPreview(cued.now.render, null, null, "song")
    }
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
  return itemSlides(item)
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
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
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

/** Move the live program to a slide of an item. Take, PageUp/PageDown, Home and End use this. */
function liveGoto(scheduled: ScheduleItem, index: number): void {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  if (!slide) return
  useScheduleStore.getState().setLive(item, index)
  useBroadcastStore
    .getState()
    .setProgram(
      slide.render,
      slide.media ?? null,
      slide.slide ?? null,
      themeKindOf(item),
      programSourceKey(item, index),
    )
}

const revisions = new WeakMap<ScheduleItem, string>()

/**
 * The content an item publishes, as a string. Items are replaced, never
 * mutated, so it is cached per object. Ids stay the same when the content
 * changes: detection refines a chapter-only verse in place, an ephemeral song
 * id ignores the language mode, and a sermon summary swaps its slides.
 */
function contentRevision(item: ScheduleItem): string {
  let rev = revisions.get(item)
  if (rev !== undefined) return rev
  switch (item.kind) {
    case "scripture":
      rev = `${item.reference}|${item.verses.map((v) => `${v.book_number}.${v.chapter}.${v.verse}`).join(",")}`
      break
    case "song":
      rev = `${item.displayMode ?? "primary"}|${item.pairedLabel ?? ""}`
      break
    case "media":
      rev = item.media.id
      break
    case "presentation":
      rev = `${item.title}|${item.slides.map((s) => s.id).join(",")}`
      break
  }
  revisions.set(item, rev)
  return rev
}

/** The key Program keeps for the item, its content and the slide it shows. */
export function programSourceKey(item: ScheduleItem, index: number): string {
  return `${item.id}|${contentRevision(item)}|${index}`
}

type ProgramState = ReturnType<typeof useBroadcastStore.getState>

/** Whether Preview holds anything to take. An empty Preview never airs black. */
function hasPreview(s: ProgramState): boolean {
  return s.preview !== null || s.previewMedia !== null || s.previewSlide !== null
}

/**
 * Point Black's held frame at a slide of the live item. Black keeps the
 * slide and its source key to restore later. The key names the item's
 * content, so a refreshed item needs a new snapshot, or B restores the old
 * slide without its on-air mark.
 */
export function holdForBlack(item: ScheduleItem, index: number, buildStep: number): void {
  const held = slidesForItem(item, scriptureTheme(), songTheme())[index]
  useBroadcastStore.setState({
    preBlackProgram: held.render,
    preBlackMedia: held.media ?? null,
    preBlackSlide: held.slide ?? null,
    preBlackSource: programSourceKey(item, index),
    preBlackBuildStep: buildStep,
  })
}

/**
 * Whether Program is showing this exact item, content and slide right now.
 * Black, Clear and a countdown keep the live item as the strip's cursor but
 * take it off air, so the red on-air markers follow this and not `liveItem`
 * alone. `gapSlideId` is the on-air slide while a gap is open: the deck no
 * longer shows it, so no index of the item matches, but it is still on air.
 */
export function programShows(
  s: ProgramState,
  item: ScheduleItem | null,
  slideIndex: number,
  gapSlideId: string | null = null,
): boolean {
  if (!item || s.programCountdown || s.programSource === null) return false
  if (s.programSource === programSourceKey(item, slideIndex)) return true
  return (
    gapSlideId !== null &&
    item.kind === "presentation" &&
    s.programSlide?.id === gapSlideId &&
    s.programSource.startsWith(`${item.id}|`)
  )
}

const sameSegments = (a: VerseSegment[] | undefined, b: VerseSegment[] | undefined) =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a ?? []).every((x, i) => x.verseNumber === b![i].verseNumber && x.text === b![i].text)

/**
 * Whether Program's frame holds this slide's words, slide render and media. A
 * theme change can repaginate a passage after Take, so the same index can name
 * a different page than the one on air.
 */
export function programHasSlide(s: ProgramState, slide: ScheduleSlide | undefined): boolean {
  return frameHasSlide(s.program, s.programMedia, s.programSlide, slide)
}

/** Whether Preview's frame holds this slide. Clear preview empties the frame. */
export function previewHasSlide(s: ProgramState, slide: ScheduleSlide | undefined): boolean {
  return frameHasSlide(s.preview, s.previewMedia, s.previewSlide, slide)
}

function frameHasSlide(
  verse: VerseRenderData | null,
  media: MediaItem | null,
  frameSlide: Slide | null,
  slide: ScheduleSlide | undefined,
): boolean {
  if (!slide || !verse) return false
  return (
    (frameSlide?.id ?? null) === (slide.slide?.id ?? null) &&
    // A PowerPoint re-render keeps slide ids and bumps the image URL's version.
    (frameSlide?.background.image?.src ?? null) === (slide.slide?.background.image?.src ?? null) &&
    (media?.id ?? null) === (slide.media?.id ?? null) &&
    sameSegments(verse.segments, slide.render.segments) &&
    sameSegments(verse.secondary?.segments, slide.render.secondary?.segments)
  )
}

/**
 * The item the slide strip shows and the slide its arrows step from: the item
 * in Preview at the slide Preview holds, or the live item at its live slide
 * while Preview is empty. Null when neither has an item.
 */
export function stripCursorOf(
  s: Pick<ScheduleState, "cuedItem" | "cuedIndex" | "liveItem" | "liveSlideIndex">,
  previewHolds: boolean,
): { item: ScheduleItem; index: number; previewing: boolean } | null {
  if (previewHolds && s.cuedItem) return { item: s.cuedItem, index: s.cuedIndex, previewing: true }
  if (s.liveItem) return { item: s.liveItem, index: s.liveSlideIndex, previewing: false }
  return null
}

/** The strip's cursor as the stores hold it now. */
export function stripCursor() {
  return stripCursorOf(useScheduleStore.getState(), hasPreview(useBroadcastStore.getState()))
}

/** Whether Preview holds anything, as a hook. */
export function usePreviewHolds(): boolean {
  return useBroadcastStore(hasPreview)
}

/** True while the live item's live slide is on the output. */
export function useLiveOnAir(): boolean {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const gapSlideId = useScheduleStore((s) => (s.liveGap ? s.liveSlideId : null))
  return useBroadcastStore((s) => programShows(s, liveItem, liveSlideIndex, gapSlideId))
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

  /** Single-click a schedule item to cue it into Preview, at its first slide or at `index`. */
  selectItem: (id: string, index = 0) => {
    const s = useScheduleStore.getState()
    const item = s.items.find((i) => i.id === id)
    if (!item) return
    s.setActiveItem(id)
    cueItem(item, index)
  },
  /** Double-click a schedule item to cue it and take it live. */
  takeItem: (id: string) => {
    scheduleActions.selectItem(id)
    scheduleActions.commitLive()
  },

  /** Move the live program to a slide of the live item. */
  selectSlide: (index: number) => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem) liveGoto(liveItem, index)
  },
  nextSlide: () => scheduleActions.liveAdvance(1),
  prevSlide: () => scheduleActions.liveAdvance(-1),

  /** Click a tile in the strip: put that slide of the strip's item in Preview. Nothing airs. */
  previewSlide: (index: number) => {
    const at = stripCursor()
    if (at) cueItem(at.item, index)
  },
  /** Double-click or Enter on a tile in the strip: put it in Preview, then Take. */
  showSlide: (index: number) => {
    scheduleActions.previewSlide(index)
    scheduleActions.commitLive()
  },
  /**
   * Step Preview through the strip's item, from the slide Preview holds, or
   * from the live slide while Preview is empty. Past the item's first or last
   * slide it cues the schedule item before or after that has slides, as
   * `liveAdvance` does for the live program. Nothing airs.
   */
  previewAdvance: (delta: number) => {
    const at = stripCursor()
    if (!at) return
    const s = useScheduleStore.getState()
    const slides = itemSlides(at.item)
    const gap = at.previewing ? null : gapTarget(at.item, s.liveGap, slides, delta)
    const target = gap ?? at.index + delta
    if (target >= 0 && target < slides.length) {
      cueItem(at.item, target)
      return
    }
    const idx = s.items.findIndex((i) => i.id === at.item.id)
    if (idx === -1) return
    const dir = delta > 0 ? 1 : -1
    const neighbor = neighborWithSlides(s.items, idx, dir)
    if (!neighbor) return
    s.setActiveItem(neighbor.item.id)
    cueItem(neighbor.item, dir > 0 ? 0 : neighbor.slides.length - 1)
  },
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

  /** Empty Preview and drop the cue behind it, so nothing can take or re-cue it. */
  clearCue: () => {
    useScheduleStore.getState().setCued(null, 0)
    useBroadcastStore.getState().setPreview(null)
  },

  /**
   * Send the cued item to the live program. It becomes the live item. With
   * Preview empty this does nothing, so Take never airs what the operator
   * cleared.
   */
  commitLive: () => {
    const bs = useBroadcastStore.getState()
    if (!bs.preview && !bs.previewMedia && !bs.previewSlide) return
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
/** The schedule as the file last held it. Null until hydration reads it. */
let savedItems: ScheduleItem[] | null = null
/**
 * The schedule last handed to the store plugin, from the start of its save.
 * The plugin keeps it in memory and writes it on a later save and when Hark
 * exits, so it can reach the file while its save runs or after it failed.
 */
let heldItems: ScheduleItem[] | null = null
/**
 * Whether `savedItems` is what the schedule file holds. It is once a save in
 * this window wrote the file, or when this window is the first of the process
 * and so read the file from disk. A reloaded window loads the store plugin's
 * copy in memory instead, which a failed save never wrote.
 */
let fileKnown = false
const SAVE_DEBOUNCE_MS = 500

async function getScheduleStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await openStore("schedule.json")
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

const isVerse = (v: unknown) =>
  isObject(v) &&
  typeof v.book_number === "number" &&
  typeof v.chapter === "number" &&
  typeof v.verse === "number" &&
  typeof v.text === "string"
const isSection = (s: unknown) => isObject(s) && typeof s.text === "string"

/**
 * Check a migrated item has the fields the schedule panel and the slide
 * builder read. Anything else would crash the panel on its first render.
 */
export function isScheduleItem(x: unknown): x is ScheduleItem {
  if (!isObject(x) || typeof x.id !== "string") return false
  switch (x.kind) {
    case "scripture":
      return arrayOf(x.verses, isVerse)
    case "song":
      return typeof x.title === "string" && arrayOf(x.sections, isSection)
    case "media":
      return isObject(x.media) && typeof x.media.name === "string"
    case "presentation":
      return typeof x.title === "string" && arrayOf(x.slides, isSlide) && isMaster(x.master)
    default:
      return false
  }
}

export function hydrateSchedule(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    const store = await getScheduleStore()
    const saved = await store.get("items")
    if (saved !== undefined && saved !== null) {
      // Invalid data rejects before anything is published or saved, so the
      // schedule is reported at startup and its file stays as it was.
      if (!Array.isArray(saved)) throw new Error("The saved schedule is not a list")
      const items = migrateScheduleItems(saved)
      const bad = items.findIndex((item) => !isScheduleItem(item))
      if (bad !== -1) throw new Error(`Schedule item ${bad + 1} is not a valid item`)
      savedItems = items
      if (items.length > 0)
        useScheduleStore.setState({
          items: items.map((item) =>
            item.kind === "presentation"
              ? { ...item, master: withMasterDefaults(item.master) }
              : item.kind === "media"
                ? { ...item, media: withSavedVolume(item.media) }
                : item,
          ),
        })
    }
    savedItems ??= []
    useScheduleStore.subscribe((state, prev) => {
      if (state.items === prev.items) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        pendingSave = pendingSave.then(() => persistSchedule(useScheduleStore.getState().items))
      }, SAVE_DEBOUNCE_MS)
    })
    // A row keeps its deck's last saved copy for when the deck leaves the
    // library, so that copy reaches the disk before the library does.
    writeBeforeLibrary(flushSchedule, (decks) =>
      useScheduleStore
        .getState()
        .items.some(
          (r) => r.kind === "presentation" && !decks.some((p) => p.id === r.presentationId),
        ),
    )
  })()
  return hydrationPromise
}

/** Save the schedule. Resolves true once the file holds `items`. */
async function persistSchedule(items: ScheduleItem[]): Promise<boolean> {
  let saved = false
  await saveOrReport("schedule.json", "service plan", async () => {
    const store = await getScheduleStore()
    const held = heldItems
    heldItems = items
    await store.set("items", items).catch((e: unknown) => {
      heldItems = held
      throw e
    })
    await store.save()
    savedItems = items
    fileKnown = true
    saved = true
  })
  scheduleUnsaved = !saved
  return saved
}

/**
 * Save the schedule now instead of after the delay. Resolves false when the
 * save failed or the schedule never loaded, so the file was not written.
 */
export function saveScheduleNow(): Promise<boolean> {
  if (savedItems === null) return Promise.resolve(false)
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  const run = pendingSave.then(() => persistSchedule(useScheduleStore.getState().items))
  pendingSave = run
  return run
}

/**
 * Write the schedule now if a save is waiting or the last one failed, and
 * wait for the write. Otherwise wait for the last one. Resolves false if the
 * write failed.
 */
export function flushSchedule(): Promise<boolean> {
  return saveTimer || scheduleUnsaved ? saveScheduleNow() : pendingSave
}

/** The items the schedule file holds, or may yet hold once a save that started lands. */
export function savedScheduleItems(): readonly ScheduleItem[] {
  return [...(savedItems ?? []), ...(heldItems ?? [])]
}

/**
 * The items the schedule file holds, or may yet hold, as `savedScheduleItems`.
 * Null while what the file holds is not known, as in a reloaded window before
 * a save.
 */
export function writtenScheduleItems(): readonly ScheduleItem[] | null {
  return fileKnown ? savedScheduleItems() : null
}

/**
 * Called when this window is the first of the process. It read the schedule
 * file from disk, so the file holds what loaded, unless it did not load.
 */
export function scheduleFileRead(): void {
  if (savedItems !== null) fileKnown = true
}
