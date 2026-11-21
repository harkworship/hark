/**
 * The keys and focus rules every Studio over a slide shares: the Slides
 * Studio and the presentation theme Studio.
 */
import type { FocusEvent, KeyboardEvent as ReactKeyboardEvent } from "react"
import { redo, refocusIfLost, stopEditing, undo } from "./actions"
import { stepZoom, studioUi } from "./studio-ui"

export function isTextField(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  )
}

/**
 * The keys the whole studio answers. This runs after the canvas, grid, strip
 * and fields have had their turn, so anything they handled has stopped here.
 * `back` is the studio's Esc step. It returns false when there was nothing
 * left to back out of.
 */
export const studioKey = (back: () => boolean) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
  // Menus and popovers sit outside the studio in the page; their keys are theirs.
  if (!e.currentTarget.contains(e.target as Node) || isTextField(e.target)) return
  // The dialog marks every Esc as handled so it never closes, so Esc skips that check.
  if (e.key === "Escape") {
    if (back()) e.preventDefault()
    return
  }
  if (e.defaultPrevented) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  const ui = studioUi.get()
  if (mod && (key === "z" || e.code === "KeyZ")) {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (mod && (key === "y" || e.code === "KeyY")) {
    e.preventDefault()
    redo()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, 1) })
  } else if (mod && key === "-") {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, -1) })
  } else if (mod && key === "0") {
    e.preventDefault()
    studioUi.set({ zoom: null })
  }
}

/**
 * A text edit lasts while focus stays in its box or in a toolbar, menu or
 * panel marked to keep it. Focus that lands anywhere else in the studio ends
 * it. React events reach here from menus in portals too.
 */
export function endEditOnFocus(e: FocusEvent<HTMLDivElement>) {
  if (!studioUi.get().editingTextId) return
  const to = e.target as HTMLElement
  if (to.closest("[data-studio-text-editor], [data-studio-keep-text]")) return
  // When the focused control goes, such as a side panel closing, the dialog
  // puts focus on itself from nowhere. That focus is lost, not moved, so it
  // goes back to the box once the dialog is done with it.
  if (to === e.currentTarget && !e.relatedTarget) {
    refocusIfLost()
    return
  }
  stopEditing()
}
