/** The schedule store: its rows, its cursors and how rows change. */
import { create } from "zustand"
import type { ScheduleItem } from "@/types"
import { knownTranslationAbbrev } from "@/lib/verse-item"
import { visibleSlides } from "@/lib/presentation-migrate"
import { useBroadcastStore } from "@/stores/broadcast-store"
import type { ScheduleState } from "./state"
import { bilingualSnapshot, cameFrom, rowOf } from "./items"
import { deckSlideId } from "./slides"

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
      const first = verses[0]!
      const last = verses[verses.length - 1]!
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

  updateMedia: (mediaId, patch) =>
    set((state) => {
      const kept = <T extends ScheduleItem | null>(i: T): T =>
        i?.kind === "media" && i.media.id === mediaId
          ? { ...i, media: { ...i.media, ...patch } }
          : i
      const items = state.items.map(kept)
      const next = { cuedItem: kept(state.cuedItem), liveItem: kept(state.liveItem) }
      const row = items.some((i, at) => i !== state.items[at])
      if (!row && next.cuedItem === state.cuedItem && next.liveItem === state.liveItem) return state
      return row ? { ...next, items } : next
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
    // What is on screen stays up and steps on, as after Clear schedule. Only
    // Preview goes with its row, and so does a verse stepped from the row.
    const cued = cameFrom(get().cuedItem, id)
    set((state) => ({
      items: state.items.filter((i) => i.id !== id),
      activeItemId: state.activeItemId === id ? null : state.activeItemId,
      cuedItem: cued ? null : state.cuedItem,
    }))
    // Preview empties with its cue, so Take cannot air a row that was removed.
    if (cued) useBroadcastStore.getState().setPreview(null)
  },

  moveItem: (id, toIndex) =>
    set((state) => {
      const moved = state.items.find((i) => i.id === id)
      if (!moved) return state
      const items = state.items.filter((i) => i !== moved)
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

      const item = state.items[idx]!
      if (item.kind !== "scripture" || !item.verses[0]) return state

      found = true
      const items = [...state.items]
      // The book-only match may be another chapter: "Romans 8", then "Romans 12:1".
      items[idx]! = {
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

  updatePresentationItem: (presentationId, slides, title, size) => {
    let found = false
    set((state) => {
      // A cued copy of this deck picks up the new slides, even a one-off cue
      // from the library that is outside the schedule. The live item is left
      // alone: it is what Program shows, and that changes only on Take.
      const sameDeck = (i: ScheduleItem | null) =>
        i?.kind === "presentation" && i.presentationId === presentationId
      const patch = size ? { slides, title, size } : { slides, title }
      const cuedItem = sameDeck(state.cuedItem) ? { ...state.cuedItem!, ...patch } : state.cuedItem

      const idx = state.items.findIndex(sameDeck)
      if (idx === -1) return { cuedItem }
      found = true
      const items = [...state.items]
      items[idx] = { ...state.items[idx], ...patch } as ScheduleItem
      return { items, cuedItem }
    })
    return found
  },
}))
