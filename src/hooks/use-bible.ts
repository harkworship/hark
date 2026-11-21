import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import type { Translation, Book, Verse, CrossReference, ScheduleItem } from "@/types"
import type { SemanticSearchResult } from "@/types/detection"

// Plain functions over getState(), so components can call them without
// listing them as effect dependencies.

async function loadTranslations() {
  const translations = await invoke<Translation[]>("list_translations")
  useBibleStore.getState().setTranslations(translations)
  return translations
}

async function loadBooks(translationId?: number) {
  const id = translationId ?? useBibleStore.getState().activeTranslationId
  const books = await invoke<Book[]>("list_books", { translationId: id })
  useBibleStore.getState().setBooks(books)
  return books
}

const chapterRequests = new Map<string, Promise<Verse[]>>()

/** A chapter in one translation. */
export interface ChapterRef {
  translationId: number
  bookNumber: number
  chapter: number
}

/** The chapter asked for last. Only its lookup may replace the one shown. */
let wanted: ChapterRef | null = null
let wantedKey = ""

/**
 * Load a chapter into the store. A chapter already showing is not fetched
 * again, and concurrent calls for the same chapter share one request. A
 * lookup that finishes after a later request still resolves, but leaves the
 * chapter on screen alone, so callers can compare against currentChapter.
 */
function loadChapter(
  bookNumber: number,
  chapter: number,
  translationId?: number,
): Promise<Verse[]> {
  const id = translationId ?? useBibleStore.getState().activeTranslationId
  const key = `${id}:${bookNumber}:${chapter}`
  wanted = { translationId: id, bookNumber, chapter }
  wantedKey = key
  const shown = useBibleStore.getState().currentChapter
  const head = shown[0]
  if (
    head &&
    head.translation_id === id &&
    head.book_number === bookNumber &&
    head.chapter === chapter
  ) {
    return Promise.resolve(shown)
  }

  const pending = chapterRequests.get(key)
  if (pending) return pending

  const request = invoke<Verse[]>("get_chapter", { translationId: id, bookNumber, chapter })
    .then((verses) => {
      if (wantedKey === key) useBibleStore.getState().setCurrentChapter(verses)
      return verses
    })
    .finally(() => chapterRequests.delete(key))
  chapterRequests.set(key, request)
  return request
}

async function fetchVerse(
  bookNumber: number,
  chapter: number,
  verse: number,
  translationId?: number,
) {
  const id = translationId ?? useBibleStore.getState().activeTranslationId
  return invoke<Verse | null>("get_verse", {
    translationId: id,
    bookNumber,
    chapter,
    verse,
  })
}

async function searchVerses(query: string, limit = 20, translationId?: number) {
  const id = translationId ?? useBibleStore.getState().activeTranslationId
  const results = await invoke<Verse[]>("search_verses", {
    query,
    translationId: id,
    limit,
  })
  useBibleStore.getState().setSearchResults(results)
  return results
}

async function semanticSearch(query: string, limit = 10) {
  const results = await invoke<SemanticSearchResult[]>("semantic_search", {
    query,
    limit,
  })
  useBibleStore.getState().setSemanticResults(results)
  return results
}

async function loadCrossReferences(bookNumber: number, chapter: number, verse: number) {
  const refs = await invoke<CrossReference[]>("get_cross_references", {
    bookNumber,
    chapter,
    verse,
  })
  useBibleStore.getState().setCrossReferences(refs)
  return refs
}

// Stable references that never change between renders
export const bibleActions = {
  loadTranslations,
  loadBooks,
  loadChapter,
  /** The chapter asked for last, which may still be loading. */
  wantedChapter: (): ChapterRef | null => wanted,
  fetchVerse,
  searchVerses,
  semanticSearch,
  loadCrossReferences,
  /** Point the Bible panel at a verse the caller already put in Preview. It never cues. */
  navigateToVerse: (bookNumber: number, chapter: number, verse: number) =>
    useBibleStore
      .getState()
      .setPendingNavigation({ bookNumber, chapter, verse, cue: false, focus: true }),
  selectVerse: (verse: Verse | null) => {
    useBibleStore.getState().selectVerse(verse)
    // Selecting a verse by click, arrow keys, detection or queue cues it into
    // Preview. It only goes live when the operator hits Take.
    if (verse) {
      scheduleActions.cueVerse(verse, `${verse.book_name} ${verse.chapter}:${verse.verse}`)
    }
  },
}

/** The verse the Bible panel last cued into Preview. */
let panelCue: ScheduleItem | null = null

/** The item the Bible panel last cued, so a late translation change can tell its own cue. */
export const panelCued = (): ScheduleItem | null => panelCue

/** Cue a verse from the Bible panel and remember it as the panel's own cue. */
export function cueVerse(verse: Verse): void {
  bibleActions.selectVerse(verse)
  panelCue = useScheduleStore.getState().cuedItem
}

// For components that need reactive store data
export function useBible() {
  const translations = useBibleStore((s) => s.translations)
  const activeTranslationId = useBibleStore((s) => s.activeTranslationId)
  const books = useBibleStore((s) => s.books)
  const currentChapter = useBibleStore((s) => s.currentChapter)
  const searchResults = useBibleStore((s) => s.searchResults)
  const semanticResults = useBibleStore((s) => s.semanticResults)
  const selectedVerse = useBibleStore((s) => s.selectedVerse)
  const crossReferences = useBibleStore((s) => s.crossReferences)

  return {
    translations,
    activeTranslationId,
    books,
    currentChapter,
    searchResults,
    semanticResults,
    selectedVerse,
    crossReferences,
    ...bibleActions,
  }
}
