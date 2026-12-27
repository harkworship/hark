/**
 * The presentation theme Studio's own state, and whether its draft is unsaved.
 * A quit asks this too, so it stays apart from the Studio's code, which loads
 * when the Studio opens.
 */
import { create } from "zustand"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideMaster } from "@/types/presentation"
import { sameValue } from "@/lib/same-value"

interface PresThemeUi {
  /**
   * The master as it was opened or last saved. The draft is unsaved when it
   * differs in value. Null for a new theme, which has never been saved.
   */
  savedMaster: SlideMaster | null
  savedName: string
  saving: "saving" | "failed" | null
  /** The leave question, and what to do once it is answered. */
  confirm: "leave" | null
  afterLeave: (() => void) | null
  /** The id of the theme the delete question is about. */
  deleting: string | null
}

export const initial: PresThemeUi = {
  savedMaster: null,
  savedName: "",
  saving: null,
  confirm: null,
  afterLeave: null,
  deleting: null,
}

export const usePresThemeUi = create<PresThemeUi>(() => ({ ...initial }))
export const presThemeUi = {
  set: (patch: Partial<PresThemeUi>) => usePresThemeUi.setState(patch),
  get: () => usePresThemeUi.getState(),
}

/** Unsaved when the master or the name is not what was opened or last saved, by value. */
export function isDirty(): boolean {
  const s = usePresentationStore.getState()
  const ui = presThemeUi.get()
  return themeIsDirty(s.draft?.master, s.themeDraftName, ui.savedMaster, ui.savedName)
}

/** The same test for a selector, which has the state and the saved copy in hand. */
export function themeIsDirty(
  master: SlideMaster | undefined,
  name: string,
  savedMaster: SlideMaster | null,
  savedName: string,
): boolean {
  if (!master) return false
  return !sameValue(master, savedMaster) || name !== savedName
}
