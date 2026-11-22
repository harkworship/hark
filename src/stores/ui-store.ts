import { create } from "zustand"

/** Which missing-key prompt is open, if any. */
export type KeyPrompt = "deepgram" | "openrouter" | null

/** Which column the Screens window opens on: "ndi" opens the NDI stream, the rest open Main. */
export type ScreensTab = "themes" | "motion" | "output" | "ndi"

interface UiState {
  /** Keyboard shortcut cheat-sheet overlay. */
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  toggleHelp: () => void
  keyPrompt: KeyPrompt
  setKeyPrompt: (prompt: KeyPrompt) => void
  /** The Screens dialog is open on this tab. */
  screens: ScreensTab | null
  openScreens: (tab?: ScreensTab) => void
  closeScreens: () => void
}

export const useUiStore = create<UiState>((set) => ({
  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  toggleHelp: () => set((s) => ({ helpOpen: !s.helpOpen })),
  keyPrompt: null,
  setKeyPrompt: (keyPrompt) => set({ keyPrompt }),
  screens: null,
  openScreens: (tab = "themes") => set({ screens: tab }),
  closeScreens: () => set({ screens: null }),
}))
