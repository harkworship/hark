/**
 * WebKit on Linux never hears the button let go at the end of a drag, so it
 * takes the next press for the same one and leaves out its `pointerdown`.
 * Menus, sliders and the slide canvas start on that event, so the first click
 * after moving a row or a slide did nothing. Send it for them, just before the
 * `mousedown` that does come. As with a real one, a control that takes it
 * keeps the mouse press to itself.
 */
export function startPressAfterDrag(): () => void {
  let dragged = false
  let pointerId = 1
  const down = (e: PointerEvent) => {
    dragged = false
    pointerId = e.pointerId
  }
  const drag = () => void (dragged = true)
  const mouse = (e: MouseEvent) => {
    if (!dragged || !e.target) return
    const { bubbles, cancelable, composed, view, detail, button, buttons } = e
    const { screenX, screenY, clientX, clientY, ctrlKey, shiftKey, altKey, metaKey } = e
    const press = new PointerEvent("pointerdown", {
      ...{ bubbles, cancelable, composed, view, detail, button, buttons },
      ...{ screenX, screenY, clientX, clientY, ctrlKey, shiftKey, altKey, metaKey },
      ...{ pointerId, pointerType: "mouse", isPrimary: true },
    })
    if (e.target.dispatchEvent(press)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  window.addEventListener("pointerdown", down, true)
  window.addEventListener("dragstart", drag, true)
  window.addEventListener("mousedown", mouse, true)
  return () => {
    window.removeEventListener("pointerdown", down, true)
    window.removeEventListener("dragstart", drag, true)
    window.removeEventListener("mousedown", mouse, true)
  }
}
