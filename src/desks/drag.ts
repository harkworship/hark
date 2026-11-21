/**
 * The drag in progress, if any. Esc reads this so it can put a dragged piece
 * back without ending the edit.
 */
let cancel: (() => void) | null = null

/** The edit layer registers how to abandon its drag. Pass null when it ends. */
export function setDragCancel(fn: (() => void) | null): void {
  cancel = fn
}

/** Abandon the drag in progress. Returns false when there was none. */
export function cancelDrag(): boolean {
  if (!cancel) return false
  const fn = cancel
  cancel = null
  fn()
  return true
}

/** Whether a drag is in progress. A second pointer must not start another. */
export function isDragging(): boolean {
  return cancel !== null
}
