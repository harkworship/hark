/**
 * Which deck the New look panel is open for. Every New look button, on a
 * deck card, in the Presentations action bar and in the Studio's top bar,
 * sets this and nothing else, so the panel is one thing in one place.
 */
import { create } from "zustand"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"

export const useNewLookUi = create<{
  deckId: string | null
  /** Puts focus back where it was once the panel closes. */
  back: () => void
}>(() => ({ deckId: null, back: () => {} }))

export const openNewLook = (deckId: string, back: () => void) =>
  useNewLookUi.setState({ deckId, back })
export const closeNewLook = () => useNewLookUi.setState({ deckId: null })

/** The way back to the button that was pressed. Read it at the press, while the button has focus. */
export function backTo(button: HTMLElement): () => void {
  const held = focusHoldsKeys()
  return () => button.isConnected && keepFocus(button, held)
}
