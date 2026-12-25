// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startPressAfterDrag } from "./press-after-drag"

let stop: () => void
let button: HTMLButtonElement
const pressed = vi.fn<(e: PointerEvent) => void>()
const moused = vi.fn()

beforeEach(() => {
  button = document.body.appendChild(document.createElement("button"))
  button.addEventListener("pointerdown", pressed)
  button.addEventListener("mousedown", moused)
  stop = startPressAfterDrag()
})
afterEach(() => {
  stop()
  button.remove()
  vi.clearAllMocks()
})

const pointer = (type: string, pointerId = 1) =>
  button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId }))
function mouse(init: MouseEventInit = {}) {
  const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, ...init })
  button.dispatchEvent(e)
  return e
}
/** A drag as WebKit on Linux reports it: the press, then no release. */
function drag() {
  pointer("pointerdown", 7)
  mouse()
  button.dispatchEvent(new Event("dragstart", { bubbles: true }))
  button.dispatchEvent(new Event("dragend", { bubbles: true }))
  vi.clearAllMocks()
}

describe("the first press after a drag", () => {
  it("reaches what listens for a press when the webview leaves it out", () => {
    drag()
    mouse({ button: 2, buttons: 2, clientX: 40, clientY: 30, ctrlKey: true, detail: 1 })
    expect(pressed).toHaveBeenCalledOnce()
    expect(pressed.mock.calls[0]![0]).toMatchObject({
      type: "pointerdown",
      pointerId: 7,
      pointerType: "mouse",
      isPrimary: true,
      bubbles: true,
      button: 2,
      buttons: 2,
      clientX: 40,
      clientY: 30,
      ctrlKey: true,
    })
    expect(moused).toHaveBeenCalledOnce()
  })

  it("is said once, and the press after it is left alone", () => {
    drag()
    mouse()
    mouse()
    expect(pressed).toHaveBeenCalledOnce()
  })

  it("is not said twice when the webview does report it", () => {
    drag()
    pointer("pointerdown")
    mouse()
    expect(pressed).toHaveBeenCalledOnce()
  })

  it("keeps the mouse press from a control that took it", () => {
    drag()
    button.addEventListener("pointerdown", (e) => e.preventDefault(), { once: true })
    expect(mouse().defaultPrevented).toBe(true)
    expect(moused).not.toHaveBeenCalled()
  })

  it("adds nothing to a press with no drag before it", () => {
    mouse()
    expect(pressed).not.toHaveBeenCalled()
    expect(moused).toHaveBeenCalledOnce()
  })

  it("stops with the engine", () => {
    drag()
    stop()
    mouse()
    expect(pressed).not.toHaveBeenCalled()
  })
})
