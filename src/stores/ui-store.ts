import { create } from "zustand"

/** Which missing-key prompt is open, if any. */
export type KeyPrompt = "deepgram" | "openrouter" | null

interface UiState {
  /** Keyboard shortcut cheat-sheet overlay. */
  helpOpen: boolean
  setHelpOpen: (open: boolean) => void
  toggleHelp: () => void
  keyPrompt: KeyPrompt
  setKeyPrompt: (prompt: KeyPrompt) => void
}

export const useUiStore = create<UiState>((set) => ({
  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  toggleHelp: () => set((s) => ({ helpOpen: !s.helpOpen })),
  keyPrompt: null,
  setKeyPrompt: (keyPrompt) => set({ keyPrompt }),
}))
