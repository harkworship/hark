/**
 * Keys that reach the page but were not meant for it, where Space is Show and
 * B is Blank. They do nothing.
 *
 * On a busy computer the webview hands keys over late, one at a time, but a
 * click at once. A key can so arrive after a click the operator made later:
 * the end of a name typed in a field that has closed since, or a Show meant
 * for what was in Preview before that click picked something else.
 *
 * And an operator who thinks a field has the keys types words at the page.
 */
import { pressedAt } from "@/lib/pressed-at"
import { currentPreviewRevision } from "@/stores/broadcast-store"
import { focusHoldsKeys, MODAL_OPEN, OWNS_KEYS } from "./key-focus"

/** Keys pressed before this were for a field, a control or a window, not for the page. */
let elsewhereUntil = 0
/** A Show pressed before this was for what was in Preview then. */
let previewUntil = 0
/** The last click, and what was in Preview when it was made. */
let click = { at: 0, preview: 0 }

function notePreview() {
  if (click.preview !== currentPreviewRevision()) previewUntil = click.at
}

function onPointerDown(e: PointerEvent) {
  notePreview()
  click = { at: pressedAt(e), preview: currentPreviewRevision() }
  const own = document.activeElement?.closest(OWNS_KEYS) ?? document.querySelector(MODAL_OPEN)
  if (own || focusHoldsKeys()) elsewhereUntil = click.at
}

/** Whether the click that followed this key was handled first, and took away what the key was for. */
export function overtaken(e: KeyboardEvent, shows: boolean): boolean {
  notePreview()
  return pressedAt(e) < (shows ? Math.max(elsewhereUntil, previewUntil) : elsewhereUntil)
}

/** Letters typed closer together than this are words. */
const TYPING_MS = 1000
let typedAt = 0

/**
 * Whether this Space or Enter goes on from a letter that does nothing where it
 * was typed, so it is part of what is being typed. A B still blanks: hiding the
 * screen after a slip of the finger can't wait, and it's undone with the same
 * key. Also notes such a letter, so every one typed outside a field comes here.
 */
export function isTyping(e: KeyboardEvent, bound: boolean): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  const at = pressedAt(e)
  const typing = at - typedAt < TYPING_MS
  if (e.key === " " || e.key === "Enter") return typing
  if (e.key.length === 1 && (typing || !bound)) typedAt = at
  return false
}

export function watchStrayKeys(): () => void {
  click = { at: 0, preview: currentPreviewRevision() }
  window.addEventListener("pointerdown", onPointerDown, true)
  return () => {
    window.removeEventListener("pointerdown", onPointerDown, true)
    elsewhereUntil = 0
    previewUntil = 0
    typedAt = 0
  }
}
