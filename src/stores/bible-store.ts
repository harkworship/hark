import { create } from "zustand"
import { notify } from "@/engine/notify"
import { openStore, saveOrReport } from "@/lib/saved-store"
import { invoke } from "@tauri-apps/api/core"
import type { Store } from "@tauri-apps/plugin-store"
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

/**
 * Switch to the saved Bible, and take it once Rust has it. A saved Bible that
 * has since been removed, or whose file did not open this time, is refused,
 * so Hark stays on the one Rust has.
 */
export async function hydrateBibleStore(): Promise<void> {
  const store = await openStore("bible.json")
  const value = await store.get<number>("activeTranslationId")
  const saved = typeof value === "number" ? value : useBibleStore.getState().activeTranslationId
  let active: ActiveTranslation
  try {
    active = await askForBible(saved)
  } catch (e) {
    console.warn(`[bible] Saved Bible ${saved} is not here, keeping the current one`, e)
    active = await askForBible(await invoke<number>("get_active_translation"))
  }
  useBibleStore.getState().followTranslation(active)
}

let file: Store | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()

/**
 * Write the picked Bible now if a write is waiting, and wait for it. A failed
 * write reports itself. Used before the window closes.
 */
export function flushBible(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() =>
      saveOrReport("bible.json", "Bible translation", async () => {
        await file?.set("activeTranslationId", useBibleStore.getState().activeTranslationId)
        await file?.save()
      }),
    )
  }
  return pendingSave
}

/** Subscribe to activeTranslationId changes and persist to disk with debounce. */
export async function initBiblePersistence(): Promise<void> {
  try {
    file = await openStore("bible.json")
    let prev = useBibleStore.getState().activeTranslationId

    useBibleStore.subscribe((state) => {
      const id = state.activeTranslationId
      if (id === prev) return
      prev = id
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => void flushBible(), 500)
    })
  } catch (e) {
    console.error("[bible] Failed to init persistence subscription", e)
    notify.error("Hark could not start saving the Bible translation", {
      detail: "The translation you pick will not be remembered after you quit.",
    })
  }
}
