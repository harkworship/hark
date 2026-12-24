/** Press a key on `target`, as the webview does. Returns the event, to see who kept it. */
export function press(target: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    code: key === " " ? "Space" : key,
    ...init,
  })
  target.dispatchEvent(e)
  return e
}

/**
 * Enter on whatever has focus, as the webview does it. A keydown nobody kept
 * goes on to press the button that has focus by then, which may not be where
 * the key began. `act` lets React draw in between, as it does in the webview.
 */
export function enter(act: (run: () => void) => void): void {
  let kept = false
  act(() => void (kept = press(document.activeElement ?? document.body, "Enter").defaultPrevented))
  const now = document.activeElement
  if (!kept && now instanceof HTMLButtonElement) act(() => now.click())
}

/** What the webview does for Tab: keydown, focus moves, keyup. */
export function tabTo(el: HTMLElement): void {
  press(document.activeElement ?? document.body, "Tab")
  el.focus()
  el.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
}

/**
 * What the webview does for a click that gives `el` focus. The press is let go
 * of, or a slow run turns it into a long press that opens the menu there.
 */
export function clickInto(el: HTMLElement): void {
  el.dispatchEvent(new Event("pointerdown", { bubbles: true }))
  el.focus()
  el.dispatchEvent(new Event("pointerup", { bubbles: true }))
  el.click()
}

/** The pointer moves onto `el`, as the webview says it. */
export function pointAt(el: Element): void {
  const at = pointAt.count++
  el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, screenX: at }))
}
pointAt.count = 1

/**
 * What the webview does for a double click. The second press can land on
 * another row than the first, when the rows moved in between.
 */
export function doubleClick(el: Element, first = el): void {
  const send = (to: Element, type: string, detail: number) =>
    to.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }))
  send(first, "click", 1)
  send(el, "click", 2)
  send(el, "dblclick", 2)
}
