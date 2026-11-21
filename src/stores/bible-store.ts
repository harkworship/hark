import { create } from "zustand"
import { notify } from "@/engine/notify"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { invoke } from "@tauri-apps/api/core"
import type { Translation, Verse, CrossReference } from "@/types"

/**
 * The backend's active translation and its revision. Every change there, from
 * the picker or a voice command, bumps the revision. Rust numbers a switch as
 * its request arrives, so the revision orders a switch against any other.
 */
export interface ActiveTranslation {
  translation_id: number
  revision: number
}

export interface BibleState {
  translations: Translation[]
  activeTranslationId: number
  /** The revision of the last backend translation applied here. */
  translationRevision: number
  selectedVerse: Verse | null
  currentChapter: Verse[]
  crossReferences: CrossReference[]

  setTranslations: (translations: Translation[]) => void
  setActiveTranslation: (id: number) => void
  /**
   * Apply a translation from the backend, unless one with a newer revision
   * was already applied. Replies and events arrive out of order, so a late
   * one never undoes a newer pick.
   */
  followTranslation: (active: ActiveTranslation) => void
  selectVerse: (verse: Verse | null) => void
  setCurrentChapter: (verses: Verse[]) => void
  setCrossReferences: (refs: CrossReference[]) => void
}

export const useBibleStore = create<BibleState>((set) => ({
  translations: [],
  activeTranslationId: 1, // KJV default
  translationRevision: 0,
  selectedVerse: null,
  currentChapter: [],
  crossReferences: [],

  setTranslations: (translations) => set({ translations }),
  setActiveTranslation: (activeTranslationId) => set({ activeTranslationId }),
  followTranslation: (active) =>
    set((s) =>
      active.revision > s.translationRevision
        ? { activeTranslationId: active.translation_id, translationRevision: active.revision }
        : s,
    ),
  selectVerse: (selectedVerse) => set({ selectedVerse }),
  setCurrentChapter: (currentChapter) => set({ currentChapter }),
  setCrossReferences: (crossReferences) => set({ crossReferences }),
}))

/**
 * Ask Rust to switch the Bible. Resolves with the Bible in force afterwards,
 * which is a newer switch's if one overtook this one. Pass it to
 * `followTranslation`.
 */
export function askForBible(translationId: number): Promise<ActiveTranslation> {
  return invoke<ActiveTranslation>("set_active_translation", { translationId })
}

/** Load persisted activeTranslationId from disk into Zustand, then sync to Rust backend. */
export async function hydrateBibleStore(): Promise<void> {
  const store = await openStore("bible.json")
  const value = await store.get<number>("activeTranslationId")
  if (typeof value === "number") {
    useBibleStore.getState().setActiveTranslation(value)
  }
  useBibleStore
    .getState()
    .followTranslation(await askForBible(useBibleStore.getState().activeTranslationId))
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
  } catch (e) {
    console.error("[bible] Failed to init persistence subscription", e)
    notify.error("Hark could not start saving the Bible translation", {
      detail: "The translation you pick will not be remembered after you quit.",
    })
  }
}
