import type { DragEvent } from "react"

/** What the drag went onto last. There is only ever one drag. */
let onto: EventTarget | null = null

/** Goes on `onDragEnter` of a box that asks `dragLeft`. */
export function noteDragEnter(e: DragEvent): void {
  onto = e.target
}

/**
 * Whether a `dragleave` means the drag left the whole box, and not one thing
 * in it for the next. A drag goes onto the next thing before it leaves the
 * last one, so only what it went onto last counts: nothing new, or something in
 * another box. WebKit leaves `relatedTarget` empty, and a fast pointer can
 * leave the window while it was last seen over the box, so neither of those can
 * tell.
 */
export const dragLeft = (e: DragEvent): boolean =>
  e.target === onto || !e.currentTarget.contains(onto as Node | null)
