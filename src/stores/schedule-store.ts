import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import type {
  ScheduleItem,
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

interface ScheduleState {
  items: ScheduleItem[]
  /** Schedule row the operator has opened/highlighted. */
  activeItemId: string | null
  /** ID of an item being flash-highlighted (e.g. duplicate add). */
  highlightedId: string | null

  /**
   * Cued vs live are tracked as item OBJECTS (not just schedule ids) so that
   * content opened outside the schedule — e.g. a hymn from the library — can be
   * cued and taken live and show its slides in the strip. An item may be
   * ephemeral (not present in `items`).
   */
  cuedItem: ScheduleItem | null
  cuedIndex: number
  liveItem: ScheduleItem | null
  liveSlideIndex: number

  // ── pure setters ──
  addScripture: (
    verses: Verse[],
    reference: string,
    opts?: { source?: ScheduleSource; confidence?: number; isChapterOnly?: boolean },
  ) => void
  addSong: (
    song: Song,
    opts?: { source?: ScheduleSource; confidence?: number } & SongDisplayOpts,
  ) => void
  addMedia: (media: MediaItem, opts?: { source?: ScheduleSource }) => void
  addPresentation: (
    presentation: Presentation,
    opts?: { source?: ScheduleSource },
  ) => void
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
 * Bilingual display options the CALLER supplies when adding/cueing a song.
 * Passed in (rather than read from `song-store`) so `schedule-store` never has
 * to import `song-store` — keeping the store dependency graph acyclic. The
 * bilingual-aware call sites (`use-songs.present` → cueSong, songs-tab's Add
 * button → addSong) read `displayMode`/`familySibling` from the song store and
 * forward them here; the schedule-strip drag-drop path leaves them absent
 * (→ "primary").
 */
export interface SongDisplayOpts {
  displayMode?: HymnDisplayMode
  sibling?: Song | null
}

let flashTimer: ReturnType<typeof setTimeout> | null = null

export const useScheduleStore = create<ScheduleState>((set, get) => ({
  items: [],
  activeItemId: null,
  highlightedId: null,
  cuedItem: null,
  cuedIndex: 0,
  liveItem: null,
  liveSlideIndex: 0,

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
          i.kind === "song" &&
          i.songId === song.id &&
          (i.hymnalSlug ?? "sda") === song.hymnalSlug,
      )
      if (dup) return state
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
      const dup = state.items.some(
        (i) => i.kind === "media" && i.media.id === media.id,
      )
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
        slides: presentation.slides,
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
      cuedItem: state.cuedItem?.id === id ? null : state.cuedItem,
    })),

  reorderItems: (fromIndex, toIndex) =>
    set((state) => {
      const items = [...state.items]
      const [moved] = items.splice(fromIndex, 1)
      items.splice(toIndex, 0, moved)
      return { items }
    }),

  clearSchedule: () =>
    set({ items: [], activeItemId: null, cuedItem: null, cuedIndex: 0 }),

  flashItem: (id) => {
    if (flashTimer) clearTimeout(flashTimer)
    set({ highlightedId: id })
    flashTimer = setTimeout(() => set({ highlightedId: null }), 1500)
  },

  setActiveItem: (activeItemId) => set({ activeItemId }),
  setCued: (cuedItem, cuedIndex) => set({ cuedItem, cuedIndex }),
  setLive: (liveItem, liveSlideIndex) => set({ liveItem, liveSlideIndex }),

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

// ── Ephemeral item builders (for content cued from outside the schedule) ──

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
 * The bilingual fields to spread onto a song schedule item, computed ONCE from
 * the caller-supplied display opts. For "primary" (or no sibling) every field
 * is absent (the spread is empty) so the item shape is identical to the legacy
 * one — no `displayMode`/`pairedSections`/`pairedLabel` keys at all. For
 * "secondary"/"both" we snapshot the ordinal pairing now (deletion-safe: the
 * live output never re-fetches the sibling).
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

function songItem(song: Song, opts?: SongDisplayOpts): SongScheduleItem {
  return {
    kind: "song",
    id: `s-${song.hymnalSlug}-${song.id}`,
    songId: song.id,
    hymnalSlug: song.hymnalSlug,
    number: song.number,
    title: song.title,
    sections: song.sections,
    ...bilingualSnapshot(song, opts),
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
    slides: p.slides,
    master: p.master,
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

const clamp = (n: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(n, hi))

// ── Action helpers (combine schedule + broadcast) ──

/** The per-type theme kind for an item (media/presentation don't use one). */
function themeKindOf(item: ScheduleItem): "scripture" | "song" | null {
  return item.kind === "scripture" ? "scripture" : item.kind === "song" ? "song" : null
}

/** The active scripture default theme — drives passage reflow into slides. */
function scriptureTheme(): BroadcastTheme | undefined {
  const bs = useBroadcastStore.getState()
  return bs.themes.find((t) => t.id === bs.scriptureThemeId)
}

/** Cue an item's slide into Preview (single-click flow; nothing airs). */
function cueItem(item: ScheduleItem, index: number): void {
  const slides = slidesForItem(item, scriptureTheme())
  const slide = slides[index]
  useScheduleStore.getState().setCued(item, index)
  useBroadcastStore
    .getState()
    .setPreview(slide?.render ?? null, slide?.media ?? null, slide?.slide ?? null, themeKindOf(item))
}

/** Move the LIVE program to a slide of the live item (strip + ↑/↓ control live). */
function liveGoto(item: ScheduleItem, index: number): void {
  const slides = slidesForItem(item, scriptureTheme())
  const slide = slides[index]
  if (!slide) return
  useScheduleStore.getState().setLive(item, index)
  useBroadcastStore
    .getState()
    .setProgram(slide.render, slide.media ?? null, slide.slide ?? null, themeKindOf(item))
}

export const scheduleActions = {
  /** Cue a Bible verse into Preview. */
  cueVerse: (verse: Verse, reference: string) => cueItem(verseItem(verse, reference), 0),
  /** Cue a multi-verse passage into Preview (slide 0 of its reflow). */
  cuePassage: (verses: Verse[], reference: string) =>
    cueItem(passageItem(verses, reference), 0),
  /**
   * Cue a song's stanza into Preview. `opts` carries the bilingual display mode
   * + sibling so the cued snapshot drives both Preview AND (on Take) Program
   * through `slidesForItem` — no separate Preview override needed.
   */
  cueSong: (song: Song, index: number, opts?: SongDisplayOpts) =>
    cueItem(songItem(song, opts), index),
  /** Cue an image/video into Preview. */
  cueMedia: (media: MediaItem) => cueItem(mediaItem(media), 0),
  /** Cue a presentation's slide into Preview. */
  cuePresentation: (presentation: Presentation, index: number) =>
    cueItem(presentationItem(presentation), index),

  /** Single-click a schedule item → cue it into Preview. */
  selectItem: (id: string) => {
    const s = useScheduleStore.getState()
    const item = s.items.find((i) => i.id === id)
    if (!item) return
    s.setActiveItem(id)
    cueItem(item, 0)
  },
  /** Double-click a schedule item → cue and Take it live. */
  takeItem: (id: string) => {
    scheduleActions.selectItem(id)
    scheduleActions.commitLive()
  },

  /** Click a slide in the strip → move the LIVE program to it. */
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
    if (liveItem) liveGoto(liveItem, slidesForItem(liveItem, scriptureTheme()).length - 1)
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

  /** Take: send the cued item to the LIVE program. It becomes the live item. */
  commitLive: () => {
    const s = useScheduleStore.getState()
    if (s.cuedItem) {
      liveGoto(s.cuedItem, s.cuedIndex)
    } else {
      // Nothing cued via the schedule — publish whatever Preview holds as a
      // one-off (no live item, so the strip stays empty).
      s.setLive(null, 0)
      useBroadcastStore.getState().take()
    }
  },

  /**
   * Advance the LIVE program (does not touch Preview). Steps within the live
   * item; stepping past its last/first slide auto-advances to the next/previous
   * SCHEDULE item (only when the live item is part of the schedule).
   */
  liveAdvance: (delta: number) => {
    // Click-to-build: consume the live slide's build steps before moving slides
    // (works for ephemeral takes too, hence before the liveItem check).
    if (useBroadcastStore.getState().stepProgramBuild(delta > 0 ? 1 : -1)) return
    const s = useScheduleStore.getState()
    if (!s.liveItem) return
    const slides = slidesForItem(s.liveItem, scriptureTheme())
    const target = s.liveSlideIndex + delta
    if (target >= 0 && target < slides.length) {
      liveGoto(s.liveItem, target)
      return
    }
    const idx = s.items.findIndex((i) => i.id === s.liveItem?.id)
    if (idx === -1) return // ephemeral live item — no cross-item advance
    const neighbor = s.items[idx + (delta > 0 ? 1 : -1)]
    if (!neighbor) return
    const nSlides = slidesForItem(neighbor, scriptureTheme())
    liveGoto(neighbor, delta > 0 ? 0 : nSlides.length - 1)
  },
}

// ── Persistence (tauri-plugin-store) — the service plan survives restarts ──
// Only `items` is persisted; the live/cued cursors start clear on boot so
// nothing auto-airs when the app opens.

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500

async function getScheduleStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load("schedule.json", { autoSave: false, defaults: {} })
  }
  return tauriStore
}

/**
 * Coerce persisted schedule items to the current shape. Scripture items created
 * before the passage model stored a single `verse: Verse`; the app now requires
 * `verses: Verse[]`. Without this, an old persisted item leaves `item.verses`
 * undefined and every `for (const v of item.verses)` / `item.verses[0]` throws
 * on first render (white-screening the app). Migrating on hydrate also re-persists
 * the corrected shape, so the data heals itself.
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
        saveTimer = setTimeout(() => {
          saveTimer = null
          pendingSave = pendingSave.then(() =>
            persistSchedule(useScheduleStore.getState().items),
          )
        }, SAVE_DEBOUNCE_MS)
      })
    } catch {
      console.warn("[schedule] Failed to load persisted schedule, using empty")
    }
  })()
  return hydrationPromise
}

async function persistSchedule(items: ScheduleItem[]): Promise<void> {
  try {
    const store = await getScheduleStore()
    await store.set("items", items)
    await store.save()
  } catch {
    console.warn("[schedule] Failed to persist schedule")
  }
}
