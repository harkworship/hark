import { create } from "zustand"

/** Which prompt for a missing key is open, if any. */
export type KeyPrompt = "deepgram" | null

/** Which screen the Set up screens window opens on. */
export type ScreensTab = "main" | "stage" | "ndi"

interface UiState {
  /** Keyboard shortcut cheat-sheet overlay. */
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  toggleHelp: () => void
  keyPrompt: KeyPrompt
  setKeyPrompt: (prompt: KeyPrompt) => void
  /** The Set up screens window is open on this tab. */
  screens: ScreensTab | null
  /** Opening it closes the Screens menu. */
  openScreens: (tab?: ScreensTab) => void
  closeScreens: () => void
  /** The Screens menu in the top bar is open. */
  screensMenu: boolean
  openScreensMenu: () => void
  closeScreensMenu: () => void
  /** The Logo window is open. */
  logoOpen: boolean
  openLogo: () => void
  closeLogo: () => void
}

export const useUiStore = create<UiState>((set) => ({
  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  toggleHelp: () => set((s) => ({ helpOpen: !s.helpOpen })),
  keyPrompt: null,
  setKeyPrompt: (keyPrompt) => set({ keyPrompt }),
  screens: null,
  openScreens: (tab = "main") => set({ screens: tab, screensMenu: false }),
  closeScreens: () => set({ screens: null }),
  screensMenu: false,
  openScreensMenu: () => set({ screensMenu: true }),
  closeScreensMenu: () => set({ screensMenu: false }),
  logoOpen: false,
  openLogo: () => set({ logoOpen: true }),
  closeLogo: () => set({ logoOpen: false }),
}))
