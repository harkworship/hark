/**
 * The keys and focus rules every Studio over a slide shares: the Slides
 * Studio and the presentation theme Studio.
 */
import type { FocusEvent, KeyboardEvent as ReactKeyboardEvent } from "react"
import { redo, refocusIfLost, stopEditing, undo } from "./actions"
import { isLetterKey } from "@/lib/keys"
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

/** What a Studio does for the keys they all answer. */
export interface StudioKeyActions {
  /** The Esc step. Returns false when there was nothing left to back out of. */
  back: () => boolean
  undo: () => void
  redo: () => void
  /** One zoom step in or out, or null to fit. */
  zoom: (step: 1 | -1 | null) => void
  /** Ctrl+S. Leave it out when the Studio saves as you go. */
  save?: () => void
  /** Keys only this Studio has, tried last. Return true when handled. */
  other?: (e: ReactKeyboardEvent<HTMLDivElement>, mod: boolean) => boolean
}

/**
 * The keys the whole studio answers. This runs after the canvas, grid, strip
 * and fields have had their turn, so anything they handled has stopped here.
 */
export const makeStudioKey = (a: StudioKeyActions) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
  // Menus and popovers sit outside the studio in the page; their keys are theirs.
  if (!e.currentTarget.contains(e.target as Node) || isTextField(e.target)) return
  // The dialog marks every Esc as handled so it never closes, so Esc skips that check.
  if (e.key === "Escape") {
    if (a.back()) e.preventDefault()
    return
  }
  if (e.defaultPrevented) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  if (mod && isLetterKey(e, "z")) {
    e.preventDefault()
    if (e.shiftKey) a.redo()
    else a.undo()
  } else if (mod && isLetterKey(e, "y")) {
    e.preventDefault()
    a.redo()
  } else if (mod && isLetterKey(e, "s") && a.save) {
    e.preventDefault()
    a.save()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    a.zoom(1)
  } else if (mod && key === "-") {
    e.preventDefault()
    a.zoom(-1)
  } else if (mod && key === "0") {
    e.preventDefault()
    a.zoom(null)
  } else if (a.other?.(e, mod)) {
    e.preventDefault()
  }
}

/** The keys of the studios over a slide: the Slides Studio and the presentation theme Studio. */
export const studioKey = (back: () => boolean, save?: () => void) =>
  makeStudioKey({
    back,
    undo,
    redo,
    save,
    zoom: (step) => {
      const ui = studioUi.get()
      studioUi.set({ zoom: step === null ? null : stepZoom(ui.zoom ?? ui.fitScale, step) })
    },
  })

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
