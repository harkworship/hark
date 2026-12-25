// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { startKeymap } from "@/engine/keymap"
import { scheduleActions } from "@/stores/schedule-store"
import { pass } from "@/test/clock"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu"

/** jsdom has no PointerEvent, so build a mouse event that Radix reads as one. */
function pointer(target: Element, type: string) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })
  Object.assign(e, { pointerType: "mouse", pointerId: 1 })
  act(() => void target.dispatchEvent(e))
}

function key(target: Element, k: string) {
  const code = k === " " ? "Space" : k
  act(
    () =>
      void target.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, code, bubbles: true, cancelable: true }),
      ),
  )
}

/** Radix moves focus on close from a zero timeout. */
const settle = () => pass(0)

const option = (name: string) =>
  [...document.querySelectorAll('[role="option"],[role="menuitem"]')].find(
    (el) => el.textContent === name,
  ) as HTMLElement

describe("focus after a select or menu closes", () => {
  let root: Root
  let stopKeys: () => void
  let take: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    vi.useFakeTimers()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = () => {}
    document.body.innerHTML = ""
    take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    stopKeys = startKeymap()
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root.render(
        <>
          <Select defaultValue="niv">
            <SelectTrigger aria-label="Translation">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="niv">NIV</SelectItem>
              <SelectItem value="esv">ESV</SelectItem>
            </SelectContent>
          </Select>
          <DropdownMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>Duplicate</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>,
      ),
    )
  })

  afterEach(() => {
    act(() => root.unmount())
    stopKeys()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const selectTrigger = () => document.querySelector('[aria-label="Translation"]') as HTMLElement
  const menuTrigger = () =>
    document.querySelector('[data-slot="dropdown-menu-trigger"]') as HTMLElement
  const isOpen = () => document.querySelector('[role="listbox"],[role="menu"]') !== null

  it("lets Space take after a mouse pick in a select", async () => {
    pointer(selectTrigger(), "pointerdown")
    // The button comes up over the trigger, which Radix ignores.
    pointer(selectTrigger(), "pointerup")
    expect(isOpen()).toBe(true)
    pointer(option("ESV"), "pointerdown")
    pointer(option("ESV"), "pointerup")
    await settle()

    expect(isOpen()).toBe(false)
    expect(selectTrigger().textContent).toBe("ESV")
    expect(document.activeElement).not.toBe(selectTrigger())

    key(document.activeElement ?? document.body, " ")
    expect(take).toHaveBeenCalledTimes(1)
    expect(isOpen()).toBe(false)
  })

  it("keeps focus on the select trigger after a keyboard open and pick", async () => {
    act(() => selectTrigger().focus())
    key(selectTrigger(), "Enter")
    expect(isOpen()).toBe(true)
    key(option("ESV"), "Enter")
    await settle()

    expect(isOpen()).toBe(false)
    expect(selectTrigger().textContent).toBe("ESV")
    expect(document.activeElement).toBe(selectTrigger())
  })

  it("lets Space take after a mouse pick in a menu", async () => {
    pointer(menuTrigger(), "pointerdown")
    expect(isOpen()).toBe(true)
    act(() => option("Duplicate").click())
    await settle()

    expect(isOpen()).toBe(false)
    expect(document.activeElement).not.toBe(menuTrigger())
    key(document.activeElement ?? document.body, " ")
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("keeps focus on the menu trigger after a keyboard open and pick", async () => {
    act(() => menuTrigger().focus())
    key(menuTrigger(), "Enter")
    expect(isOpen()).toBe(true)
    key(option("Duplicate"), "Enter")
    await settle()

    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe(menuTrigger())
  })

  // A pick can open a window that has focus while the menu fades out, and a
  // popover closes as soon as focus goes anywhere else.
  it("leaves focus alone while a closed menu fades out under the pointer", async () => {
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const animationName = el.getAttribute("data-state") === "closed" ? "exit" : "enter"
      return new Proxy(real(el, pseudo), {
        get: (styles, name) =>
          name === "animationName" ? animationName : (Reflect.get(styles, name) as unknown),
      })
    })
    const opened = document.body.appendChild(document.createElement("button"))

    pointer(menuTrigger(), "pointerdown")
    const item = option("Duplicate")
    act(() => item.click())
    act(() => opened.focus())
    expect(isOpen()).toBe(true)

    pointer(item, "pointermove")
    expect(document.activeElement).toBe(opened)
    pointer(item, "pointerout")
    expect(document.activeElement).toBe(opened)
  })
})
