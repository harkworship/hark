import { act } from "react"

/** jsdom has no PointerEvent, so build a mouse event that Radix reads as one. */
export function pointerDown(target: Element) {
  const e = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
  Object.assign(e, { pointerType: "mouse", pointerId: 1 })
  act(() => void target.dispatchEvent(e))
}

/** Open a Radix dropdown from its trigger. */
export function openMenu(trigger: Element) {
  pointerDown(trigger)
}

/** Menu items live in a portal, so look in the whole document. */
export function menuItem(name: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
    (el) => el.textContent?.trim() === name,
  )
}

/** Set an input's value the way React hears it. */
export function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

export function pressEnter(el: Element, shiftKey = false) {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true }),
    )
  })
}

/** Let promises and Radix's zero timeouts run. */
export const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 10)))

export function mountEnv() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
}
