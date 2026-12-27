import { create } from "zustand"

/** Which prompt for a missing key is open, if any. */
export type KeyPrompt = "deepgram" | null

/** Which screen the Set up screens window opens on. */
export type ScreensTab = "main" | "stage" | "ndi" | "alerts"

interface UiState {
  /** Keyboard shortcut cheat-sheet overlay. */
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  toggleHelp: () => void
  keyPrompt: KeyPrompt
  setKeyPrompt: (prompt: KeyPrompt) => void
  alertOpen: boolean
  openAlert: () => void
  closeAlert: () => void
  /** The Set up screens window was opened from the Alert window, which comes back after it. */
  backToAlert: boolean
  /** The Set up screens window is open on this tab. */
  screens: ScreensTab | null
  /** Opening it closes the Screens menu. */
  openScreens: (tab?: ScreensTab) => void
  closeScreens: () => void
  /** The Screens menu in the top bar is open. */
  screensMenu: boolean
  openScreensMenu: () => void
  closeScreensMenu: () => void
}

export const useUiStore = create<UiState>((set) => ({
  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  toggleHelp: () => set((s) => ({ helpOpen: !s.helpOpen })),
  keyPrompt: null,
  setKeyPrompt: (keyPrompt) => set({ keyPrompt }),
  alertOpen: false,
  openAlert: () => set({ alertOpen: true, screensMenu: false }),
  closeAlert: () => set({ alertOpen: false }),
  backToAlert: false,
  screens: null,
  openScreens: (tab = "main") =>
    set((s) => ({
      screens: tab,
      screensMenu: false,
      alertOpen: false,
      backToAlert: s.alertOpen || s.backToAlert,
    })),
  closeScreens: () => set((s) => ({ screens: null, alertOpen: s.backToAlert, backToAlert: false })),
  screensMenu: false,
  openScreensMenu: () => set({ screensMenu: true }),
  closeScreensMenu: () => set({ screensMenu: false }),
}))
