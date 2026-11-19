import { create } from "zustand"
import { load } from "@tauri-apps/plugin-store"
import { invoke } from "@tauri-apps/api/core"
import type { Translation, Verse, CrossReference } from "@/types"
import type { SemanticSearchResult } from "@/types/detection"

interface BibleState {
  translations: Translation[]
  activeTranslationId: number
  searchResults: Verse[]
  semanticResults: SemanticSearchResult[]
  selectedVerse: Verse | null
  currentChapter: Verse[]
  crossReferences: CrossReference[]

  setTranslations: (translations: Translation[]) => void
  setActiveTranslation: (id: number) => void
  setSearchResults: (results: Verse[]) => void
  setSemanticResults: (results: SemanticSearchResult[]) => void
  selectVerse: (verse: Verse | null) => void
  setCurrentChapter: (verses: Verse[]) => void
  setCrossReferences: (refs: CrossReference[]) => void
}

export const useBibleStore = create<BibleState>((set) => ({
  translations: [],
  activeTranslationId: 1, // KJV default
  searchResults: [],
  semanticResults: [],
  selectedVerse: null,
  currentChapter: [],
  crossReferences: [],

  setTranslations: (translations) => set({ translations }),
  setActiveTranslation: (activeTranslationId) => set({ activeTranslationId }),
  setSearchResults: (searchResults) => set({ searchResults }),
  setSemanticResults: (semanticResults) => set({ semanticResults }),
  selectVerse: (selectedVerse) => set({ selectedVerse }),
  setCurrentChapter: (currentChapter) => set({ currentChapter }),
  setCrossReferences: (crossReferences) => set({ crossReferences }),
}))

/**
 * The Bible in force after a switch, as Rust reports it. Rust numbers every
 * switch as it arrives, from the app or from a voice command, and keeps the
 * newest. `seq` is the number of the switch that set it.
 */
export interface ActiveBible {
  translation_id: number
  seq: number
}

/** The number of the newest switch the store shows. */
let shownSeq = 0

/**
 * Show the Bible a switch left in force, unless a newer switch is shown
 * already. A reply or event that arrives late then changes nothing, so the
 * store ends on the same Bible as Rust.
 */
export function showBible(won: ActiveBible): void {
  if (won.seq <= shownSeq) return
  shownSeq = won.seq
  useBibleStore.getState().setActiveTranslation(won.translation_id)
}

/**
 * Ask Rust to switch the Bible. Resolves with the Bible in force afterwards,
 * which is a newer switch's if one overtook this one. Pass it to `showBible`.
 */
export function askForBible(translationId: number): Promise<ActiveBible> {
  return invoke<ActiveBible>("set_active_translation", { translationId })
}

/** Load persisted activeTranslationId from disk into Zustand, then sync to Rust backend. */
export async function hydrateBibleStore(): Promise<void> {
  try {
    const store = await load("bible.json", { autoSave: false, defaults: {} })
    const value = await store.get<number>("activeTranslationId")
    if (typeof value === "number") {
      useBibleStore.getState().setActiveTranslation(value)
    }
    showBible(await askForBible(useBibleStore.getState().activeTranslationId))
  } catch {
    console.warn("[bible] Failed to hydrate bible store, using defaults")
  }
}

/** Subscribe to activeTranslationId changes and persist to disk with debounce. */
export async function initBiblePersistence(): Promise<void> {
  try {
    const store = await load("bible.json", { autoSave: false, defaults: {} })
    let timer: ReturnType<typeof setTimeout> | null = null
    let prev = useBibleStore.getState().activeTranslationId

    useBibleStore.subscribe((state) => {
      const id = state.activeTranslationId
      if (id === prev) return
      prev = id
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        await store.set("activeTranslationId", id)
        await store.save()
      }, 500)
    })
  } catch {
    console.warn("[bible] Failed to init persistence subscription")
  }
}
