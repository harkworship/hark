/**
 * Pointer gestures for the Studio canvases. Listeners go on only for the
 * length of one drag, so nothing listens while the pointer is idle.
 */

/**
 * Follow one pointer until it lifts. `onEnd` gets the last event, or null
 * when the drag was cancelled by Esc or by the system.
 */
export function track(
  pointerId: number,
  onMove: (ev: PointerEvent) => void,
  onEnd: (ev: PointerEvent | null) => void,
): () => void {
  const move = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) onMove(ev)
  }
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return
    stop()
    onEnd(ev)
  }
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return
    stop()
    onEnd(null)
  }
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return
    ev.preventDefault()
    ev.stopPropagation()
    stop()
    onEnd(null)
  }
  function stop() {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", up)
    window.removeEventListener("pointercancel", cancel)
    window.removeEventListener("keydown", key, true)
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", up)
  window.addEventListener("pointercancel", cancel)
  window.addEventListener("keydown", key, true)
  return stop
}

/** Turn a screen delta into an element's own frame, for rotated boxes. */
export function unrotate(dx: number, dy: number, deg: number): [number, number] {
  if (!deg) return [dx, dy]
  const r = (-deg * Math.PI) / 180
  return [dx * Math.cos(r) - dy * Math.sin(r), dx * Math.sin(r) + dy * Math.cos(r)]
}
