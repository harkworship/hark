import { useSyncExternalStore } from "react"
import { songActions } from "@/hooks/use-songs"

/** A library the Library window can show. */
export type LibraryTab = "songs" | "media" | "slides"

export interface LibraryState {
  /** The Library window is up. */
  open: boolean
  tab: LibraryTab
}

const INITIAL: LibraryState = { open: false, tab: "slides" }

let state: LibraryState = INITIAL
const listeners = new Set<() => void>()

function set(next: Partial<LibraryState>) {
  state = { ...state, ...next }
  for (const l of listeners) l()
}

/**
 * The Library window, opened on Slides with ⌘L or from the Search piece's More. One
 * tab at a time drives the shared song search, so the window and a tall
 * Search piece share the tab.
 */
export const library = {
  get: () => state,

  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  /** Pick a tab. Songs opens with an empty field, so it shows the browse list, not an earlier search. */
  choose(tab: LibraryTab) {
    if (tab === "songs" && state.tab !== "songs") void songActions.search("")
    set({ tab })
  },

  /** Open the window, on a tab if one is given, else on the last one. */
  open(tab?: LibraryTab) {
    if (tab) library.choose(tab)
    set({ open: true })
  },

  close() {
    set({ open: false })
  },

  reset() {
    state = INITIAL
    for (const l of listeners) l()
  },
}

export function useLibrary(): LibraryState {
  return useSyncExternalStore(library.subscribe, library.get, library.get)
}
