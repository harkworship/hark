/**
 * One way out for the Studio's Done and for closing Hark's main window. Both
 * write the latest deck to disk first and ask before leaving work that did
 * not reach the disk.
 */
import type { Window } from "@tauri-apps/api/window"
import { ask } from "@tauri-apps/plugin-dialog"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"

/**
 * Write the open deck and the library, and go round again while edits land
 * during the write. Resolves true once nothing is newer than the disk, and
 * false when a write fails.
 */
export async function saveLatest(): Promise<boolean> {
  for (;;) {
    const s = usePresentationStore.getState()
    const draft = s.isEditorOpen ? s.draft : null
    if (draft) s.saveEditor()
    const items = usePresentationStore.getState().items
    if (!(await flushPresentations())) return false
    const now = usePresentationStore.getState()
    if ((now.isEditorOpen ? now.draft : null) === draft && now.items === items) return true
  }
}

const ASK = {
  studio: {
    message:
      "Hark couldn't write this deck to disk. If you close the Studio, your changes stay in Hark until it quits, but they are not saved.",
    okLabel: "Close anyway",
  },
  quit: {
    message:
      "Hark couldn't write your latest deck changes to disk. If you quit now, they are lost.",
    okLabel: "Quit without saving",
  },
} as const

/**
 * Save the latest deck. When that fails, ask whether to leave anyway.
 * Resolves true when it is fine to leave. If the question itself can't be
 * shown, leaving goes ahead so a broken dialog can't trap the operator.
 */
export async function saveBeforeLeaving(what: keyof typeof ASK): Promise<boolean> {
  if (await saveLatest()) return true
  try {
    return await ask(ASK[what].message, {
      title: "The deck didn't save",
      kind: "warning",
      okLabel: ASK[what].okLabel,
      cancelLabel: what === "quit" ? "Don't quit" : "Keep editing",
    })
  } catch (err) {
    console.error("[save] could not ask before leaving", err)
    return true
  }
}

/**
 * Save before the main window closes. Tauri waits for the handler and closes
 * the window unless it calls preventDefault. A handler that throws would
 * leave the window open, so errors are caught and the window closes. A second
 * close while the first still waits goes straight through, so a write that
 * never ends can't hold the window open.
 */
export function saveOnClose(win: Pick<Window, "onCloseRequested">): Promise<() => void> {
  let waiting = false
  return win.onCloseRequested(async (event) => {
    if (waiting) return
    waiting = true
    try {
      if (!(await saveBeforeLeaving("quit"))) event.preventDefault()
    } catch (err) {
      console.error("[save] close handler failed", err)
    } finally {
      waiting = false
    }
  })
}
