import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores"
import { scheduleActions } from "@/stores/schedule-store"
import type { Translation, Verse, CrossReference, ScheduleSource } from "@/types"

// Plain functions over getState(), so components can call them without
// listing them as effect dependencies.

/** Numbers the list requests, and the newest one whose list went in. */
let listsAsked = 0
let listShown = 0

/**
 * Load the list of Bibles. A list asked for before one already shown is
 * older, so when it lands late it leaves the newer one alone: an Add and a
 * Remove that finish together can't undo each other.
 */
async function loadTranslations() {
  const asked = ++listsAsked
  const translations = await invoke<Translation[]>("list_translations")
  if (asked > listShown) {
    listShown = asked
    useBibleStore.getState().setTranslations(translations)
  }
  return translations
}

const chapterRequests = new Map<string, Promise<Verse[]>>()

/** The chapter asked for last. Only its lookup may replace the one shown. */
let wantedChapter = ""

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
  wantedChapter = key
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
      if (wantedChapter === key) useBibleStore.getState().setCurrentChapter(verses)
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
  loadChapter,
  fetchVerse,
  loadCrossReferences,
  /**
   * Selecting a verse by click, arrow keys, detection or queue cues it into
   * Preview. It only goes live when the operator hits Take. `source` says
   * where it came from, such as the heard card.
   */
  selectVerse: (verse: Verse | null, source?: ScheduleSource) => {
    useBibleStore.getState().selectVerse(verse)
    if (verse) {
      scheduleActions.cueVerse(verse, `${verse.book_name} ${verse.chapter}:${verse.verse}`, source)
    }
  },
  /** Select a verse and put it on screen now, leaving what is cued in Preview. */
  showVerse: (verse: Verse) => {
    useBibleStore.getState().selectVerse(verse)
    scheduleActions.showVerse(verse, `${verse.book_name} ${verse.chapter}:${verse.verse}`)
  },
  /** Cue verses into Preview: one as a verse, several as one passage. */
  selectVerses: (verses: Verse[], reference: string, source?: ScheduleSource) => {
    if (verses.length === 1) return bibleActions.selectVerse(verses[0]!, source)
    useBibleStore.getState().selectVerse(verses[0] ?? null)
    scheduleActions.cuePassage(verses, reference, source)
  },
  /** Put verses on screen now, one as a verse, several as one passage. */
  showVerses: (verses: Verse[], reference: string) => {
    if (verses.length === 1) return bibleActions.showVerse(verses[0]!)
    if (!verses[0]) return
    useBibleStore.getState().selectVerse(verses[0])
    scheduleActions.showPassage(verses, reference)
  },
}
