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
import {
  currentFit,
  sameFit,
  mainScreen,
  sameSpan,
  slidesForItem,
  themeForScreen,
  wordSpan,
  type SlideFit,
  type WordSpan,
} from "@/lib/schedule-slides"
import { frameRunsOver, onFontsLoaded } from "@/lib/measure-canvas"
import { useOutputStore } from "@/stores/output-store"
import { knownTranslationAbbrev } from "@/hooks/use-broadcast"
import { cachedChapter, chapterFailed, fetchChapter } from "@/lib/chapters"
import {
  currentPreviewRevision,
  currentProgramRevision,
  isHeld,
  screenTicket,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import type { BroadcastTheme, VerseRenderData, VerseSegment } from "@/types/broadcast"
import { pairSections, type HymnDisplayMode } from "@/lib/hymn-pairing"
import { visibleSlides } from "@/lib/presentation-migrate"
import { notify } from "@/engine/notify"
import { SETTLE_MS } from "@/engine/island"
import { usePresentationStore, writeBeforeLibrary } from "@/stores/presentation-store"
import { formatBinding, resolveBindings } from "@/lib/hotkeys"
import { useSettingsStore } from "@/stores/settings-store"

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
  addPresentation: (
    presentation: Presentation,
    opts?: { source?: ScheduleSource; at?: number },
  ) => void
  removeItem: (id: string) => void
  reorderItems: (fromIndex: number, toIndex: number) => void
  clearSchedule: () => void
  flashItem: (id: string) => void
  setActiveItem: (id: string | null) => void
  setCued: (item: ScheduleItem | null, index: number) => void
  setLive: (item: ScheduleItem | null, slideIndex: number) => void

  /** Find a scripture item holding every one of these verses of a chapter. Returns index or -1. */
  findDuplicateScripture: (bookNumber: number, chapter: number, ...verses: number[]) => number
  /**
   * Refine a chapter-only scripture item in place with the verses heard next,
   * one or a passage. Their translation is stored with their text, so the label
   * always names the translation the words are in.
   */
  updateEarlyRef: (verses: Verse[], reference: string) => boolean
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
    size?: { w: number; h: number },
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

/**
 * Cue only these sections of the song, by index, as one item. `source` says
 * where it came from, such as the heard card.
 */
type CueSongOpts = SongDisplayOpts & { only?: number[]; source?: ScheduleSource }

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
        translation: knownTranslationAbbrev(first.translation_id),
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
        size: presentation.size,
        source: opts?.source ?? "manual",
        confidence: 1,
        addedAt: Date.now(),
      }
      if (opts?.at === undefined) return { items: [...state.items, item] }
      const items = [...state.items]
      items.splice(Math.max(0, Math.min(opts.at, items.length)), 0, item)
      return { items }
    }),

  removeItem: (id) => {
    // A verse stepped from the row goes with it.
    const cued = cameFrom(get().cuedItem, id)
    set((state) => ({
      items: state.items.filter((i) => i.id !== id),
      activeItemId: state.activeItemId === id ? null : state.activeItemId,
      liveItem: state.liveItem?.id === id ? null : state.liveItem,
      liveGap: state.liveItem?.id === id ? null : state.liveGap,
      cuedItem: cued ? null : state.cuedItem,
    }))
    // Preview empties with its cue, so Take cannot air a row that was removed.
    if (cued) useBroadcastStore.getState().setPreview(null)
  },

  reorderItems: (fromIndex, toIndex) =>
    set((state) => {
      const items = [...state.items]
      const [moved] = items.splice(fromIndex, 1)
      items.splice(toIndex, 0, moved)
      return { items }
    }),

  clearSchedule: () => {
    // A cued row goes with Preview. A one-off cue, such as a verse from
    // search, was never in the schedule and stays, so the Slides bar and
    // Preview keep agreeing.
    const wasRow = rowOf(get().items, get().cuedItem) >= 0
    set({ items: [], activeItemId: null, ...(wasRow ? { cuedItem: null, cuedIndex: 0 } : {}) })
    if (wasRow) useBroadcastStore.getState().setPreview(null)
  },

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

  findDuplicateScripture: (bookNumber, chapter, ...verses) =>
    get().items.findIndex(
      (i) =>
        i.kind === "scripture" &&
        verses.every((verse) =>
          i.verses.some(
            (v) => v.book_number === bookNumber && v.chapter === chapter && v.verse === verse,
          ),
        ),
    ),

  updateEarlyRef: (verses, reference) => {
    let found = false
    const first = verses[0]
    if (!first) return false
    const { book_number: bookNumber, chapter } = first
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
      // The book-only match may be another chapter: "Romans 8", then "Romans 12:1".
      items[idx] = {
        ...item,
        verses,
        reference,
        translation: knownTranslationAbbrev(first.translation_id),
        isChapterOnly: false,
      }
      return { items }
    })
    return found
  },

  updatePresentationItem: (presentationId, slides, title, live = false, size) => {
    let found = false
    set((state) => {
      // A cued copy of this deck picks up the new slides, even a one-off cue
      // from the library that is outside the schedule. The live item is left
      // alone unless `live` is set: it is what Program shows, and that
      // changes only on Take.
      const sameDeck = (i: ScheduleItem | null) =>
        i?.kind === "presentation" && i.presentationId === presentationId
      const patch = size ? { slides, title, size } : { slides, title }
      const liveItem =
        live && sameDeck(state.liveItem) ? { ...state.liveItem!, ...patch } : state.liveItem
      const cuedItem = sameDeck(state.cuedItem) ? { ...state.cuedItem!, ...patch } : state.cuedItem

      const idx = state.items.findIndex(sameDeck)
      if (idx === -1) return { liveItem, cuedItem }
      found = true
      const items = [...state.items]
      items[idx] = { ...state.items[idx], ...patch } as ScheduleItem
      return { items, liveItem, cuedItem }
    })
    return found
  },
}))

// Ephemeral item builders, for content cued from outside the schedule.

function verseItem(
  verse: Verse,
  reference: string,
  source: ScheduleSource = "manual",
): ScriptureScheduleItem {
  return {
    kind: "scripture",
    id: `v-${verse.book_number}-${verse.chapter}-${verse.verse}`,
    verses: [verse],
    reference,
    source,
    confidence: 1,
    addedAt: 0,
  }
}

function passageItem(
  verses: Verse[],
  reference: string,
  source: ScheduleSource = "manual",
): ScriptureScheduleItem {
  const first = verses[0]
  return {
    kind: "scripture",
    id: `vp-${first?.book_number}-${first?.chapter}-${first?.verse}-${verses.length}`,
    verses,
    reference,
    source,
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

/**
 * The last item built for each open song. The Songs panel lists its slides
 * and a click then cues one; both get this item, so the song is split once.
 */
const songItems = new WeakMap<Song, { key: string; sibling: Song | null; item: SongScheduleItem }>()

function songItem(song: Song, opts?: CueSongOpts): SongScheduleItem {
  const sibling = opts?.sibling ?? null
  const key = `${opts?.displayMode ?? "primary"}|${opts?.only?.join(".") ?? ""}|${opts?.source ?? "manual"}`
  const hit = songItems.get(song)
  if (hit?.key === key && hit.sibling === sibling) return hit.item
  const item = buildSongItem(song, opts)
  songItems.set(song, { key, sibling, item })
  return item
}

function buildSongItem(song: Song, opts?: CueSongOpts): SongScheduleItem {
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
    source: opts?.source ?? "manual",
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
  fit: SlideFit = currentFit(),
): ScheduleSlide[] {
  return slidesForItem(songItem(song, opts), undefined, theme, fit)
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
    size: p.size,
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
  return {
    ...item,
    title: deck.title,
    slides: visibleSlides(deck.slides),
    master: deck.master,
    size: deck.size,
  }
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

/** The scripture default theme in a broadcast store state. */
function scriptureThemeIn(s: ReturnType<typeof useBroadcastStore.getState>) {
  return s.themes.find((t) => t.id === s.scriptureThemeId)
}

/** The words of `item` a frame shows, when it shows some of them. */
function spanOf(frame: VerseRenderData | null, item: ScheduleItem): WordSpan | undefined {
  const span = frame ? wordSpan(frame) : undefined
  return span?.item === item.id ? span : undefined
}

/**
 * The live item's frame: On screen's, or the one Blank holds to bring back.
 * Null when neither shows the live item.
 */
function liveFrame(item: ScheduleItem): VerseRenderData | null {
  const bs = useBroadcastStore.getState()
  if (programShowsItem(bs, item)) return bs.program
  return bs.preBlackSource?.startsWith(`${item.id}|`) ? bs.preBlackProgram : null
}

/**
 * The slide that shows exactly `span`, or else the first one holding its
 * first words, in either language when a hymn shows two. -1 for none.
 */
function slideShowing(slides: readonly ScheduleSlide[], span: WordSpan): number {
  let holds = -1
  for (let i = 0; i < slides.length; i++) {
    const at = wordSpan(slides[i].render)
    if (!at) continue
    if (sameSpan(at, span)) return i
    const first =
      (at.start <= span.start && at.end > span.start) ||
      (at.start2 <= span.start2 && at.end2 > span.start2)
    if (holds < 0 && first) holds = i
  }
  return holds
}

/** Whether `frame` is the title slide `slides` open with. */
function showsTitle(frame: VerseRenderData | null, slides: readonly ScheduleSlide[]): boolean {
  const title = slides[0]?.render.song
  return (
    frame?.song?.kind === "title" &&
    title?.kind === "title" &&
    frame.song.title === title.title &&
    frame.song.number === title.number
  )
}

/**
 * Where a cursor at `index` of `item` goes when its slides change: to the
 * slide that shows the words `frame` shows, or else holds their first word,
 * so Next goes on from the words on screen, never back to the lines before
 * them. A title `frame` goes to the title slide when there is one again.
 * Without a frame of the item, the words the old slides had at the cursor
 * stand in. A cursor with no words to go by keeps its index within the new
 * slides. `cued` names the words, or the title, the operator cued, when
 * Preview shows a slide split again around them.
 */
function followWords(
  item: ScheduleItem,
  index: number,
  frame: VerseRenderData | null,
  old: () => ScheduleSlide[] | null,
  slides: readonly ScheduleSlide[],
  cued?: Cued,
): number {
  const title = cued === "title"
  if (title ? slides[0]?.render.song?.kind === "title" : showsTitle(frame, slides)) return 0
  const was = old()?.[index]
  const span =
    (title ? undefined : cued) ?? spanOf(frame, item) ?? (was ? wordSpan(was.render) : undefined)
  const to = span ? slideShowing(slides, span) : -1
  return to >= 0 ? to : clamp(index, 0, slides.length - 1)
}

/** Whether Preview shows these words: the same reference, lines and slide. */
function previewShows(
  preview: VerseRenderData | null,
  render: VerseRenderData | null | undefined,
): boolean {
  return !!preview && !!render && JSON.stringify(preview) === JSON.stringify(render)
}

/**
 * Put a slide in Preview in place of the one it showed, split another way.
 * It is the same row, so a Take that just moved Preview on still waits out
 * its pause, and a quick second Show can't air it unseen.
 */
function restagePreview(slide: ScheduleSlide, kind: "song" | "scripture"): void {
  const guarded = movedOn !== null && movedOn.rev === currentPreviewRevision()
  useBroadcastStore
    .getState()
    .setPreview(slide.render, slide.media ?? null, slide.slide ?? null, kind)
  if (guarded && movedOn) movedOn = { at: movedOn.at, rev: currentPreviewRevision() }
}

/** The words the operator cued, or a hymn's title slide. */
type Cued = WordSpan | "title"

/**
 * What the operator cued, while Preview shows a slide split again around it
 * or put in its place, with the cued item and Preview's counter then. Split
 * back, or with the title slide back, Preview goes back to it, not to the
 * first lines of the slide that held it. A new cue or a new copy of the item
 * lets it go.
 */
let cueAnchor: { rev: number; item: ScheduleItem; cued: Cued } | null = null

/**
 * Keep a live and cued hymn's or passage's place when its slides change. The
 * live and cued cursors move to the slides that hold the words their frames
 * show, so Next airs what follows them. On screen keeps what it shows until
 * the operator moves on, and its key, and Blank's, follow the cursor so the
 * row keeps its red. Preview takes the new split of the slide it showed, so
 * Take airs the words Preview shows. `old` gives an item's slides as they
 * were, or null when they can't be built again, as after a font loads.
 */
function keepPlace(
  kind: "song" | "scripture",
  old: (item: ScheduleItem) => ScheduleSlide[] | null,
) {
  const st = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  const patch: { liveSlideIndex?: number; cuedIndex?: number } = {}
  const keys: { programSource?: string; preBlackSource?: string } = {}
  const live = st.liveItem
  if (live?.kind === kind) {
    const slides = itemSlides(live)
    const from = st.liveSlideIndex
    const to = followWords(live, from, liveFrame(live), () => old(live), slides)
    if (to !== from) {
      patch.liveSlideIndex = to
      const was = programSourceKey(live, from)
      if (bs.programSource === was) keys.programSource = programSourceKey(live, to)
      if (bs.preBlackSource === was) keys.preBlackSource = programSourceKey(live, to)
    }
  }
  const cued = st.cuedItem
  let restage: ScheduleSlide | undefined
  let anchor: Cued | undefined
  if (cued?.kind === kind) {
    const slides = itemSlides(cued)
    let before: ScheduleSlide[] | null | undefined
    const was = () => (before === undefined ? (before = old(cued)) : before)
    const held =
      cueAnchor?.rev === currentPreviewRevision() && cueAnchor.item === cued
        ? cueAnchor.cued
        : undefined
    const to = followWords(cued, st.cuedIndex, bs.preview, was, slides, held)
    if (to !== st.cuedIndex) patch.cuedIndex = to
    anchor = held ?? spanOf(bs.preview, cued)
    const shows = anchor !== undefined || previewShows(bs.preview, was()?.[st.cuedIndex]?.render)
    // A cued title has no words, so it is held by name.
    if (anchor === undefined && shows && bs.preview?.song?.kind === "title") anchor = "title"
    const now = slides[to]
    if (shows && now && !previewShows(bs.preview, now.render)) restage = now
  }
  if (patch.liveSlideIndex !== undefined || patch.cuedIndex !== undefined) {
    useScheduleStore.setState(patch)
  }
  if (keys.programSource !== undefined || keys.preBlackSource !== undefined) {
    useBroadcastStore.setState(keys)
  }
  if (restage && cued) {
    restagePreview(restage, kind)
    const shown = wordSpan(restage.render)
    const there =
      anchor === "title"
        ? restage.render.song?.kind === "title"
        : !anchor || !shown || sameSpan(anchor, shown)
    cueAnchor =
      anchor && !there ? { rev: currentPreviewRevision(), item: cued, cued: anchor } : null
  }
}

/**
 * Call `follow` with the old and new fit when the main screen changes shape,
 * Keep words large is turned on or off, or Word size moves.
 */
function onFitChange(follow: (before: SlideFit, after: SlideFit) => void): () => void {
  type Words = { keepWordsLarge: boolean; wordSize: number }
  const words = (s: Words) => ({ large: s.keepWordsLarge, size: s.wordSize / 100 })
  const screen = () => useOutputStore.getState().monitor?.size
  const check = (before: SlideFit, after: SlideFit) => {
    if (!sameFit(before, after)) follow(before, after)
  }
  const unScreen = useOutputStore.subscribe((s, prev) => {
    const now = words(useSettingsStore.getState())
    check({ screen: prev.monitor?.size, ...now }, { screen: s.monitor?.size, ...now })
  })
  const unLarge = useSettingsStore.subscribe((s, prev) =>
    check({ screen: screen(), ...words(prev) }, { screen: screen(), ...words(s) }),
  )
  return () => {
    unScreen()
    unLarge()
  }
}

/**
 * Follow the live and cued `kind` through everything that splits it again:
 * its theme, such as a save in a designer, the main screen's shape, Keep
 * words large, Word size, and a font that finishes loading.
 */
function startFollow(
  kind: "song" | "scripture",
  themeIn: (s: ReturnType<typeof useBroadcastStore.getState>) => BroadcastTheme | undefined,
): () => void {
  const build = (item: ScheduleItem, theme: BroadcastTheme | undefined, fit: SlideFit) =>
    kind === "song"
      ? slidesForItem(item, undefined, theme, fit)
      : slidesForItem(item, theme, undefined, fit)
  const unTheme = useBroadcastStore.subscribe((s, prev) => {
    if (s.themes === prev.themes) {
      const id = kind === "song" ? "songThemeId" : "scriptureThemeId"
      if (s[id] === prev[id]) return
    }
    const before = themeIn(prev)
    if (before === themeIn(s)) return
    keepPlace(kind, (item) => build(item, before, currentFit()))
  })
  const unFit = onFitChange((before) => {
    const theme = themeIn(useBroadcastStore.getState())
    keepPlace(kind, (item) => build(item, theme, before))
  })
  const unFonts = onFontsLoaded(() => keepPlace(kind, () => null))
  return () => {
    unTheme()
    unFit()
    unFonts()
  }
}

/** Keep a live or cued hymn's place when its slides change. See {@link keepPlace}. */
export function startSongFollow(): () => void {
  return startFollow("song", songThemeIn)
}

/** Keep a live or cued passage's place when its pages change. See {@link keepPlace}. */
export function startPassageFollow(): () => void {
  return startFollow("scripture", scriptureThemeIn)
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

/** Cue an item's slide into Preview on single click. Nothing airs. False when it has no such slide. */
function cueItem(scheduled: ScheduleItem, index: number): boolean {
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
  return !!slide
}

/**
 * Move the live program to a slide of an item. Take, stepping the screen,
 * Home and End use this. False when the item has no such slide.
 */
function liveGoto(scheduled: ScheduleItem, index: number): boolean {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  const slide = slides[index]
  if (!slide) return false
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
  return true
}

/**
 * Take: put Preview's frame on screen as slide `index` of the cued item. The
 * room sees what the operator checked, with any trim or end setting made in
 * Preview, even if a theme change has split the item differently since.
 * False when the item has no such slide any more.
 */
function takeCued(scheduled: ScheduleItem, index: number): boolean {
  const item = currentItem(scheduled)
  const slides = slidesForItem(item, scriptureTheme(), songTheme())
  sayNothingToShow(item, slides)
  if (!slides[index]) {
    if (slides.length > 0) {
      notify.warn("Preview is out of date", {
        id: "take-stale",
        detail: "Its item changed after it was cued. Cue it again, then Show.",
      })
    }
    return false
  }
  const bs = useBroadcastStore.getState()
  useScheduleStore.getState().setLive(item, index)
  bs.setProgram(
    bs.preview,
    bs.previewMedia,
    bs.previewSlide,
    bs.previewKind,
    programSourceKey(item, index),
  )
  return true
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

/** Whether the room is seeing this item, regardless of where its cursor moved. */
export function programShowsItem(s: ProgramState, item: ScheduleItem | null): boolean {
  return !!item && !s.programCountdown && !!s.programSource?.startsWith(`${item.id}|`)
}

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
  const shown = wordSpan(verse)
  const candidate = wordSpan(slide.render)
  return (
    (!shown || !candidate || sameSpan(shown, candidate)) &&
    verse.song?.kind === slide.render.song?.kind &&
    verse.song?.label === slide.render.song?.label &&
    (frameSlide?.id ?? null) === (slide.slide?.id ?? null) &&
    // A PowerPoint re-render keeps slide ids and bumps the image URL's version.
    (frameSlide?.background.image?.src ?? null) === (slide.slide?.background.image?.src ?? null) &&
    (media?.id ?? null) === (slide.media?.id ?? null) &&
    sameSegments(verse.segments, slide.render.segments) &&
    sameSegments(verse.secondary?.segments, slide.render.secondary?.segments)
  )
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

/**
 * Whether the passage on screen, or held behind Blank, holds this verse in any
 * translation, so the operator can page to it. With `step`, a passage the room
 * sees moves to the slide holding the verse. One held behind Blank stays held.
 */
export function followLivePassage(
  verse: Pick<Verse, "book_number" | "chapter" | "verse">,
  step: boolean,
): boolean {
  const { liveItem, liveSlideIndex } = useScheduleStore.getState()
  if (liveItem?.kind !== "scripture" || liveItem.verses.length < 2) return false
  if (!liveSteps()) return false
  const holds = liveItem.verses.some(
    (v) =>
      v.book_number === verse.book_number && v.chapter === verse.chapter && v.verse === verse.verse,
  )
  if (!holds) return false
  if (!step || !programShowsItem(useBroadcastStore.getState(), liveItem)) return true
  const index = liveSlidesOf(liveItem).findIndex((s) =>
    s.render?.segments.some((seg) => seg.verseNumber === verse.verse),
  )
  if (index >= 0 && index !== liveSlideIndex) liveGoto(liveItem, index)
  return true
}

/**
 * The verse of an item that is one verse alone, or null. The Slides piece
 * opens such an item into its chapter, and stepping reads on through it.
 */
export function singleVerse(item: ScheduleItem | null): Verse | null {
  return item?.kind === "scripture" && item.verses.length === 1 ? item.verses[0] : null
}

/** Whether two verses are the same verse with the same words. */
function sameWords(a: Verse | null, b: Verse): boolean {
  return (
    !!a &&
    a.translation_id === b.translation_id &&
    a.book_number === b.book_number &&
    a.chapter === b.chapter &&
    a.verse === b.verse &&
    a.text === b.text
  )
}

/** The chapter a verse is in, in its translation, once it has loaded. */
export function chapterOf(verse: Verse): Verse[] | undefined {
  return cachedChapter(verse.translation_id, verse.book_number, verse.chapter)
}

/**
 * Another verse of the chapter as an item of its own, named the way `item`
 * names its book. It is not added to the schedule.
 */
function chapterVerseItem(item: ScheduleItem, to: Verse): ScriptureScheduleItem {
  const scripture = item.kind === "scripture" ? item : null
  const named = scripture?.reference.match(/^(.*\S)\s+\d+:\d+/)?.[1]
  return {
    ...verseItem(to, `${named ?? to.book_name} ${to.chapter}:${to.verse}`),
    steppedFrom: scripture?.steppedFrom ?? item.id,
  }
}

/** The last answer of `nextChapterVerse`, so its slides are built once. */
let nextVerse: { item: ScheduleItem; chapter: Verse[]; next: ScriptureScheduleItem | null } | null =
  null

/**
 * The verse Next reads on to after a single verse's last page: the next one
 * in its chapter. Null at the chapter's end, when `item` isn't one verse, or
 * when its chapter failed to load. Undefined while the chapter loads, which
 * this asks for.
 */
export function nextChapterVerse(item: ScheduleItem): ScriptureScheduleItem | null | undefined {
  const verse = singleVerse(item)
  if (!verse) return null
  const chapter = chapterOf(verse)
  if (!chapter) {
    if (chapterFailed(verse.translation_id, verse.book_number, verse.chapter)) return null
    fetchChapter(verse.translation_id, verse.book_number, verse.chapter).catch(() => {})
    return undefined
  }
  if (nextVerse?.item === item && nextVerse.chapter === chapter) return nextVerse.next
  const at = chapter.findIndex((v) => v.verse === verse.verse)
  const after = at < 0 ? undefined : chapter[at + 1]
  const next = after ? chapterVerseItem(item, after) : null
  nextVerse = { item, chapter, next }
  return next
}

/**
 * Where an item sits in the schedule: its own row, or the row a stepped verse
 * came from. -1 when it is in neither.
 */
export function rowOf(items: readonly ScheduleItem[], item: ScheduleItem | null): number {
  if (!item) return -1
  const own = items.findIndex((i) => i.id === item.id)
  if (own >= 0 || item.kind !== "scripture" || !item.steppedFrom) return own
  return items.findIndex((i) => i.id === item.steppedFrom)
}

/** Whether `item` is the row `id`, or a verse stepped from it. */
function cameFrom(item: ScheduleItem | null, id: string): boolean {
  return !!item && (item.id === id || (item.kind === "scripture" && item.steppedFrom === id))
}

type ChapterMove = number | "first" | "last"

/**
 * Steps asked for while a chapter loads, one queue for Preview and one for
 * the screen. Down then Up before the chapter is in comes to no step at all,
 * so a correction is never lost behind the first press.
 */
type Lane = "cued" | "live"
interface Waiting {
  item: ScheduleItem
  moves: ChapterMove[]
  /** The side's counter when the first step was asked for. */
  rev: number
  /** The newest step's check. */
  still: () => boolean
}
const waiting: Record<Lane, Waiting | null> = { cued: null, live: null }
const revOf = (lane: Lane) =>
  lane === "live" ? currentProgramRevision() : currentPreviewRevision()

/**
 * Move through the pages of `item`'s one verse and its chapter. A
 * chapter still loading is asked for, and the steps asked for meanwhile
 * happen in order once it is in, if the newest one's `still` holds. A step
 * after its side changed, as after Black and back, starts afresh. Past the
 * chapter's ends a step stays put.
 */
function stepInChapter(lane: Lane, item: ScheduleItem, index: number, move: ChapterMove): void {
  const verse = singleVerse(item)
  if (!verse) return
  const bs = useBroadcastStore.getState()
  const frame = lane === "live" ? bs.program : bs.preview
  const go = lane === "live" ? liveGoto : cueItem
  // Only a step that waits takes its place in line, so one that lands at
  // once, or does nothing, never cancels a heard Show still loading.
  const still = () => (lane === "live" ? stillLive(item) : stillCued(item))
  const queued = waiting[lane]
  if (queued?.item === item && queued.rev === revOf(lane)) {
    queued.moves.push(move)
    queued.still = still()
    return
  }
  waiting[lane] = null
  const chapter = chapterOf(verse)
  if (chapter) {
    const to = chapterDestination(chapter, verse, item, index, frame, [move])
    if (to) go(to.item, to.index)
    return
  }
  if (typeof move === "number") {
    const slides = itemSlides(item)
    const target =
      repaginatedTarget(frame, slides, index, move, () => runsOffScreen(frame)) ?? index + move
    if (target >= 0 && target < slides.length) {
      go(item, target)
      return
    }
  }
  const mine: Waiting = { item, moves: [move], rev: revOf(lane), still: still() }
  waiting[lane] = mine
  fetchChapter(verse.translation_id, verse.book_number, verse.chapter).then(
    (loaded) => {
      if (waiting[lane] !== mine) return
      waiting[lane] = null
      if (!mine.still()) return
      const to = chapterDestination(loaded, verse, item, index, frame, mine.moves)
      if (to) go(to.item, to.index)
    },
    () => {
      if (waiting[lane] !== mine) return
      waiting[lane] = null
      if (!mine.still()) return
      notify.warn(`Couldn't load ${verse.book_name} ${verse.chapter}`, {
        id: "chapter-load",
        detail: `${lane === "live" ? "The screen" : "Preview"} didn't change. Try the step again.`,
      })
    },
  )
}

function chapterDestination(
  chapter: Verse[],
  verse: Verse,
  origin: ScheduleItem,
  index: number,
  frame: VerseRenderData | null,
  moves: ChapterMove[],
): { item: ScheduleItem; index: number } | undefined {
  const start = chapter.findIndex((v) => v.verse === verse.verse)
  let at = start
  let item = origin
  let page = index
  let slides = itemSlides(item)
  let changedLayout = false
  for (const move of moves) {
    if (typeof move === "number") {
      const seen = frame
      const reflowed = repaginatedTarget(frame, slides, page, move, () => runsOffScreen(seen))
      const target = reflowed ?? page + move
      if (target >= 0 && target < slides.length) {
        changedLayout ||= reflowed !== null
        frame = null
        page = target
        continue
      }
    }
    const next = move === "first" ? 0 : move === "last" ? chapter.length - 1 : at + move
    if (!chapter[next] || (typeof move === "number" && at < 0)) continue
    frame = null
    if (next !== at) {
      at = next
      item = next === start ? origin : chapterVerseItem(origin, chapter[next])
      slides = itemSlides(item)
    }
    page = move === "last" || (typeof move === "number" && move < 0) ? slides.length - 1 : 0
  }
  return item !== origin || page !== index || changedLayout ? { item, index: page } : undefined
}

/**
 * Whether `item` is still the live one and nothing has changed the screen
 * since this was asked, such as Black, Clear, another Take or a newer Show. A step that
 * waits for its chapter must not undo those.
 */
function stillLive(item: ScheduleItem): () => boolean {
  const ticket = screenTicket()
  return () => useScheduleStore.getState().liveItem === item && ticket()
}
/** Whether `item` is still the cued one and Preview has not changed since. */
function stillCued(item: ScheduleItem): () => boolean {
  const rev = currentPreviewRevision()
  return () => useScheduleStore.getState().cuedItem === item && currentPreviewRevision() === rev
}

/**
 * Whether Next steps the live item: a part of it is on screen, or Blank holds
 * one to bring back. Under a countdown, or once it is cleared, Next leaves the
 * screen alone.
 */
export function liveSteps(): boolean {
  const { liveItem } = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  if (programShowsItem(bs, liveItem)) return true
  return !!liveItem && !!bs.preBlackSource?.startsWith(`${liveItem.id}|`)
}

/**
 * Whether a part of the live item is on screen, so stepping it only changes
 * which part the room sees. Black, Clear and a countdown keep the live item as the
 * cursor but take it off air, and a step then would open the screen. So it
 * does nothing and says why.
 */
function liveOnAir(): boolean {
  const { liveItem } = useScheduleStore.getState()
  const bs = useBroadcastStore.getState()
  if (!liveItem) return false
  // Any part of the item counts: a theme change can move the live index
  // while the page put up before it stays on screen.
  if (programShowsItem(bs, liveItem)) return true
  if (isHeld(bs)) {
    const key = formatBinding(resolveBindings(useSettingsStore.getState().hotkeys).blank)
    notify.info("The screen is blank", {
      id: "step-off-air",
      detail: `Press ${key} to bring it back, then step.`,
    })
  } else
    notify.info("Nothing from the last item is on screen", {
      id: "step-off-air",
      detail: "Show a part to put it back on screen.",
    })
  return false
}

/**
 * Whether `frame` runs off the bottom of the main screen as it draws now, even
 * at the smallest size its words shrink to. A frame split for a smaller theme,
 * a lower Word size or a wider screen can, after a change while it was up.
 */
function runsOffScreen(frame: VerseRenderData | null): boolean {
  if (!frame) return false
  const theme = frame.song ? songTheme() : scriptureTheme()
  return !!theme && frameRunsOver(themeForScreen(theme, mainScreen()), frame)
}

/**
 * The slide to step to when the passage or hymn on air has been split
 * differently since it went up, by a theme, the main screen's shape, Word
 * size or a font that loaded late, so its index no longer names what the room
 * sees. Step to the slide that holds the first unread words in that
 * direction. Null when the slide at the index still shows those words.
 * `cut` says whether the frame runs off the screen as it draws now, so the
 * room saw only its top.
 */
function repaginatedTarget(
  frame: VerseRenderData | null,
  slides: readonly ScheduleSlide[],
  index: number,
  delta: number,
  cut: () => boolean = () => false,
): number | null {
  const shown = frame && wordSpan(frame)
  const first = slides.findIndex(({ render }) => wordSpan(render))
  if (!shown || first < 0 || wordSpan(slides[first].render)?.item !== shown.item) return null
  const at = slides[index] && wordSpan(slides[index].render)
  if (at && sameSpan(at, shown)) return null
  if (delta > 0) {
    // The first slide with words the room hasn't seen, in either language.
    // A frame cut off at the bottom showed the room only its top, and no one
    // knows how much, so Next airs it again from the slide holding its first
    // words. That may repeat a line but never skips one.
    const top = cut()
    const next = slides.findIndex(({ render }) => {
      const span = wordSpan(render)
      if (!span) return false
      return top
        ? span.end > shown.start || span.end2 > shown.start2
        : span.end > shown.end || span.end2 > shown.end2
    })
    return next >= 0 ? next : slides.length
  }
  for (let i = slides.length - 1; i >= 0; i--) {
    const span = wordSpan(slides[i].render)
    if (span && (span.start < shown.start || span.start2 < shown.start2)) return i
  }
  // Back from the first words: a hymn's title slide, or past the start.
  return first - 1
}

/**
 * Where a step of `delta` goes in the live item's slides, as Next and
 * Previous work it out: a deck's click builds aside, from the words On screen
 * shows, or Blank holds, when the item has been split again since they went
 * up. It may land past either end, where the item has no more slides.
 */
export function liveStepTarget(slides: readonly ScheduleSlide[], delta: number): number {
  const s = useScheduleStore.getState()
  if (!s.liveItem) return -1
  const frame = liveFrame(s.liveItem)
  // A title slide left on screen after the theme dropped it steps on to the
  // first words, or nowhere back.
  if (frame?.song?.kind === "title" && slides[0]?.render.song?.kind !== "title") {
    return delta > 0 ? 0 : -1
  }
  return (
    gapTarget(s.liveItem, s.liveGap, slides, delta) ??
    repaginatedTarget(frame, slides, s.liveSlideIndex, delta, () => runsOffScreen(frame)) ??
    s.liveSlideIndex + delta
  )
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
    scheduleActions.clearCue()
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
function takePreview(): boolean {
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
function justMovedOn(): boolean {
  return (
    !!movedOn && movedOn.rev === currentPreviewRevision() && Date.now() - movedOn.at < SETTLE_MS
  )
}

export const scheduleActions = {
  /** Cue a Bible verse into Preview. `source` says where it came from, such as the heard card. */
  cueVerse: (verse: Verse, reference: string, source?: ScheduleSource) => {
    cueItem(verseItem(verse, reference, source), 0)
  },
  /** Cue a multi-verse passage into Preview (slide 0 of its reflow). */
  cuePassage: (verses: Verse[], reference: string, source?: ScheduleSource) => {
    cueItem(passageItem(verses, reference, source), 0)
  },
  /**
   * Cue a song's stanza into Preview. `opts` carries the bilingual display mode
   * and sibling, so the cued snapshot drives Preview and, on Take, Program
   * through `slidesForItem`. Preview needs no separate override.
   */
  cueSong: (song: Song, index: number, opts?: CueSongOpts) => {
    cueItem(songItem(song, opts), index)
  },
  /** Cue an image/video into Preview. */
  cueMedia: (media: MediaItem) => {
    cueItem(mediaItem(media), 0)
  },
  /** Cue a presentation's slide into Preview. */
  cuePresentation: (presentation: Presentation, index: number) => {
    cueItem(presentationItem(presentation), index)
  },

  /**
   * Put a verse on screen now, leaving Preview as it is. The heard card's
   * Show and hands-off mode use it, so what the operator cued stays cued.
   */
  showVerse: (verse: Verse, reference: string) => {
    liveGoto(verseItem(verse, reference), 0)
  },
  /** Put a passage on screen from its first slide now, leaving Preview as it is. */
  showPassage: (verses: Verse[], reference: string) => {
    liveGoto(passageItem(verses, reference), 0)
  },
  /** Put a song's stanza on screen now, leaving Preview as it is. */
  showSong: (song: Song, index: number, opts?: CueSongOpts) => {
    liveGoto(songItem(song, opts), index)
  },

  /**
   * Single-click a schedule item to cue it into Preview, at its first slide or
   * at `index`. False when Preview got nothing, such as a deck with every
   * slide hidden.
   */
  selectItem: (id: string, index = 0): boolean => {
    const s = useScheduleStore.getState()
    const item = s.items.find((i) => i.id === id)
    if (!item) return false
    s.setActiveItem(id)
    return cueItem(item, index)
  },
  /** Double-click a schedule item to cue it and take it live. */
  takeItem: (id: string) => {
    scheduleActions.selectItem(id)
    scheduleActions.commitLive()
  },

  /** Move the live program to a slide of the live item. */
  selectSlide: (index: number) => {
    const { liveItem } = useScheduleStore.getState()
    if (liveItem && liveOnAir()) liveGoto(liveItem, index)
  },
  nextSlide: () => scheduleActions.liveAdvance(1),
  prevSlide: () => scheduleActions.liveAdvance(-1),

  /** A click on a part of the item in Preview: cue that part. Nothing airs. */
  previewSlide: (index: number) => {
    const { cuedItem } = useScheduleStore.getState()
    if (cuedItem) cueItem(cuedItem, index)
  },
  /** Double-click or Enter on a part of the item in Preview: cue it, then Take. */
  showSlide: (index: number) => {
    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    // Cueing the part Preview already holds would count as a new cue and let
    // a quick second Enter air the row a Take just moved on to, unseen.
    const held =
      cuedItem &&
      cuedIndex === index &&
      previewHasSlide(useBroadcastStore.getState(), itemSlides(cuedItem)[index])
    if (!held) scheduleActions.previewSlide(index)
    scheduleActions.commitLive()
  },
  /**
   * A click on a verse of the cued verse's chapter: cue that verse instead.
   * The same verse with other words, such as a heard verse that came in
   * partial, is cued again with the chapter's words.
   */
  previewChapterVerse: (verse: Verse) => {
    const { cuedItem } = useScheduleStore.getState()
    const cued = singleVerse(cuedItem)
    if (!cuedItem || !cued || sameWords(cued, verse)) return
    waiting.cued = null
    cueItem(chapterVerseItem(cuedItem, verse), 0)
  },
  /**
   * Double-click or Enter on a verse of the cued verse's chapter: cue it,
   * then Take, so the words of the row pressed are what airs.
   */
  showChapterVerse: (verse: Verse) => {
    scheduleActions.previewChapterVerse(verse)
    if (sameWords(singleVerse(useScheduleStore.getState().cuedItem), verse)) {
      scheduleActions.commitLive()
    }
  },
  /** A click on a verse of the live verse's chapter: put it on screen. */
  liveChapterVerse: (verse: Verse) => {
    const { liveItem } = useScheduleStore.getState()
    const live = singleVerse(liveItem)
    if (!liveItem || !live || sameWords(live, verse) || !liveOnAir()) return
    waiting.live = null
    liveGoto(chapterVerseItem(liveItem, verse), 0)
  },
  /**
   * Step Preview through the cued item, or through the chapter of a cued
   * verse. It stops at the ends, and with nothing cued it does nothing.
   * Nothing airs.
   */
  previewAdvance: (delta: number) => {
    const { cuedItem, cuedIndex } = useScheduleStore.getState()
    if (!cuedItem) return
    if (singleVerse(cuedItem)) {
      stepInChapter("cued", cuedItem, cuedIndex, delta)
      return
    }
    const target = cuedIndex + delta
    if (target >= 0 && target < itemSlides(cuedItem).length) cueItem(cuedItem, target)
  },
  firstSlide: () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    if (!liveItem || !liveOnAir()) return
    if (singleVerse(liveItem)) stepInChapter("live", liveItem, liveSlideIndex, "first")
    else liveGoto(liveItem, 0)
  },
  lastSlide: () => {
    const { liveItem, liveSlideIndex } = useScheduleStore.getState()
    if (!liveItem || !liveOnAir()) return
    if (singleVerse(liveItem)) stepInChapter("live", liveItem, liveSlideIndex, "last")
    else liveGoto(liveItem, liveSlidesOf(liveItem).length - 1)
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
   * Send the cued item to the live program. It becomes the live item, and
   * Preview moves on to the next schedule item or empties. With Preview
   * empty this does nothing, so Take never airs what the operator cleared.
   * False when nothing went up.
   */
  commitLive: (): boolean => {
    if (!justMovedOn()) return takePreview()
    notify.info("Preview just moved on", {
      id: "take-settle",
      detail: "Check the next item in Preview, then Show it.",
    })
    return false
  },

  /**
   * Step the live program without touching Preview. A slide's click builds
   * go first. Then it steps through the live item, or through the chapter of
   * a live verse, and stops at the ends.
   */
  liveAdvance: (delta: number) => {
    // This sits before the liveItem check so it works for ephemeral takes too.
    if (useBroadcastStore.getState().stepProgramBuild(delta > 0 ? 1 : -1)) return
    const s = useScheduleStore.getState()
    if (!s.liveItem || !liveOnAir()) return
    if (singleVerse(s.liveItem)) {
      stepInChapter("live", s.liveItem, s.liveSlideIndex, delta)
      return
    }
    const slides = liveSlidesOf(s.liveItem)
    const target = liveStepTarget(slides, delta)
    if (target >= 0 && target < slides.length) liveGoto(s.liveItem, target)
  },

  /**
   * Show the schedule item after the live one, when Preview holds it. A video
   * set to go on to the next item when it ends uses this.
   */
  liveNextItem: () => {
    const s = useScheduleStore.getState()
    if (!liveOnAir()) return
    const at = rowOf(s.items, s.liveItem)
    const next = at >= 0 ? neighborWithSlides(s.items, at, 1) : null
    // The next row goes on as Preview has it, as a Take would, with any trim
    // or change made there, and Preview moves on. When the operator cleared
    // Preview or cued something else, the last frame stays up instead, since
    // nothing they staged is the next row.
    if (
      next &&
      s.cuedItem &&
      cameFrom(s.cuedItem, next.item.id) &&
      previewHasSlide(useBroadcastStore.getState(), itemSlides(s.cuedItem)[s.cuedIndex])
    ) {
      takePreview()
      return
    }
    notify.info("The video ended", {
      id: "video-next",
      detail: next
        ? "The next item isn't in Preview, so the last frame stays up. Cue it and press Enter."
        : "There's no next item in the schedule. The last frame stays up until you Show something else.",
    })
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
