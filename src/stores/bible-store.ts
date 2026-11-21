import { create } from "zustand"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { invoke } from "@tauri-apps/api/core"
import type { Translation, Book, Verse, CrossReference } from "@/types"
import type { SemanticSearchResult } from "@/types/detection"

interface PendingNavigation {
  bookNumber: number
  chapter: number
  verse: number
  /**
   * False when the verse is already in Preview, or must not go there. The
   * panel then only shows it, so a late chapter load cannot cue it again over
   * something newer.
   */
  cue?: boolean
  /**
   * True for the operator's own navigation, like a Present click. The panel
   * takes focus when the chapter lands, but only if focus has not moved since
   * the request. Typing in the quick box never sets it.
   */
  focus?: boolean
}

interface BibleState {
  translations: Translation[]
  activeTranslationId: number
  books: Book[]
  searchResults: Verse[]
  semanticResults: SemanticSearchResult[]
  selectedVerse: Verse | null
  currentChapter: Verse[]
  crossReferences: CrossReference[]
  pendingNavigation: PendingNavigation | null

  setTranslations: (translations: Translation[]) => void
  setActiveTranslation: (id: number) => void
  setBooks: (books: Book[]) => void
  setSearchResults: (results: Verse[]) => void
  setSemanticResults: (results: SemanticSearchResult[]) => void
  selectVerse: (verse: Verse | null) => void
  setCurrentChapter: (verses: Verse[]) => void
  setCrossReferences: (refs: CrossReference[]) => void
  setPendingNavigation: (nav: PendingNavigation | null) => void
}

let translationChanges = 0

/**
 * Counts translation changes. A reply that read the translation before a
 * newer change compares this, so it cannot put the older choice back.
 */
export const translationVersion = () => translationChanges

export const useBibleStore = create<BibleState>((set) => ({
  translations: [],
  activeTranslationId: 1, // KJV default
  books: [],
  searchResults: [],
  semanticResults: [],
  selectedVerse: null,
  currentChapter: [],
  crossReferences: [],
  pendingNavigation: null,

  setTranslations: (translations) => set({ translations }),
  setActiveTranslation: (activeTranslationId) => {
    translationChanges++
    set({ activeTranslationId })
  },
  setBooks: (books) => set({ books }),
  setSearchResults: (searchResults) => set({ searchResults }),
  setSemanticResults: (semanticResults) => set({ semanticResults }),
  selectVerse: (selectedVerse) => set({ selectedVerse }),
  setCurrentChapter: (currentChapter) => set({ currentChapter }),
  setCrossReferences: (crossReferences) => set({ crossReferences }),
  setPendingNavigation: (pendingNavigation) => set({ pendingNavigation }),
}))

/** Load persisted activeTranslationId from disk into Zustand, then sync to Rust backend. */
export async function hydrateBibleStore(): Promise<void> {
  const store = await openStore("bible.json")
  const value = await store.get<number>("activeTranslationId")
  if (typeof value === "number") {
    useBibleStore.getState().setActiveTranslation(value)
  }
  await invoke("set_active_translation", {
    translationId: useBibleStore.getState().activeTranslationId,
  })
}

/** Subscribe to activeTranslationId changes and persist to disk with debounce. */
export async function initBiblePersistence(): Promise<void> {
  try {
    const store = await openStore("bible.json")
    let timer: ReturnType<typeof setTimeout> | null = null
    let prev = useBibleStore.getState().activeTranslationId

    useBibleStore.subscribe((state) => {
      const id = state.activeTranslationId
      if (id === prev) return
      prev = id
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void saveOrReport("bible.json", "Bible translation", async () => {
          await store.set("activeTranslationId", id)
          await store.save()
        })
      }, 500)
    })
  } catch {
    console.warn("[bible] Failed to init persistence subscription")
  }
}
