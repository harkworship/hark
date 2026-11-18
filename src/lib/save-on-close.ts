/**
 * Write the open deck to disk before the main window closes. Tauri waits for
 * the handler, then closes the window, so a change made in the last moment
 * before quitting is not lost. A failed write doesn't stop the close.
 */
import type { Window } from "@tauri-apps/api/window"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"

export function saveOnClose(win: Pick<Window, "onCloseRequested">): Promise<() => void> {
  return win.onCloseRequested(async () => {
    const s = usePresentationStore.getState()
    if (s.isEditorOpen) s.saveEditor()
    await flushPresentations()
  })
}
