// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Verse } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { PreviewPanel } from "@/components/panels/preview-panel"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { startKeymap } from "./keymap"

function press(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }))
}

describe("operator keys", () => {
  let stop: () => void
  let take: ReturnType<typeof vi.spyOn>
  let next: ReturnType<typeof vi.spyOn>
  let black: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    document.body.innerHTML = ""
    take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => {})
    next = vi.spyOn(scheduleActions, "nextSlide").mockImplementation(() => {})
    black = vi.fn<() => void>()
    useBroadcastStore.setState({ toggleBlack: black, isDesignerOpen: false })
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    vi.restoreAllMocks()
  })

  it("takes on Space from the page", () => {
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  /** What the webview does for Tab: keydown, focus moves, keyup. */
  function tabTo(el: HTMLElement) {
    press(document.activeElement ?? document.body, { key: "Tab" })
    el.focus()
    document.activeElement?.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
  }

  function button(): HTMLButtonElement {
    const b = document.createElement("button")
    document.body.appendChild(b)
    return b
  }

  it("lets a button Tab moved to have Space and Enter", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("takes on Space after a click left focus on a button, until Tab moves it there", () => {
    const b = button()
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.focus()
    const space = new KeyboardEvent("keydown", {
      code: "Space",
      key: " ",
      bubbles: true,
      cancelable: true,
    })
    b.dispatchEvent(space)
    expect(take).toHaveBeenCalledTimes(1)
    // The webview would click the button for a Space it was let have.
    expect(space.defaultPrevented).toBe(true)

    b.blur()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space after a click on the button Tab had already reached", () => {
    const b = button()
    tabTo(b)
    // Clicking the focused button fires no focusin.
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(2)
  })

  it("keeps Space and Enter on the tabbed button after the window comes back", () => {
    const b = button()
    tabTo(b)
    window.dispatchEvent(new FocusEvent("blur"))
    // Chromium fires focusin on the focused element again when the window returns.
    b.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    press(b, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("forgets a Tab whose keyup was lost when the window went away", () => {
    const trigger = button()
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    trigger.focus()
    // Tab goes down, then the window loses focus before focus moves.
    press(trigger, { key: "Tab" })
    window.dispatchEvent(new FocusEvent("blur"))
    // Later a script hands focus back to the trigger.
    trigger.blur()
    trigger.focus()
    press(trigger, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("does not count Ctrl+Tab as moving focus", () => {
    const b = button()
    press(document.body, { key: "Tab", ctrlKey: true })
    b.focus()
    press(b, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a closing dialog puts focus back on the button that opened it", () => {
    const trigger = button()
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    trigger.focus()
    // Inside the dialog the operator tabs between its controls.
    const inDialog = button()
    tabTo(inDialog)
    // The dialog closes and hands focus back to its trigger.
    inDialog.remove()
    trigger.focus()
    press(trigger, { code: "Space", key: " " })
    press(trigger, { code: "Enter", key: "Enter" })
    expect(take).toHaveBeenCalledTimes(2)
  })

  it("leaves arrows to an open menu", () => {
    const menu = document.createElement("div")
    menu.setAttribute("role", "menu")
    const item = document.createElement("div")
    item.setAttribute("role", "menuitem")
    menu.appendChild(item)
    document.body.appendChild(menu)
    press(item, { key: "ArrowDown", code: "ArrowDown" })
    expect(next).not.toHaveBeenCalled()
    press(document.body, { key: "ArrowDown", code: "ArrowDown" })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it("skips a key a focused widget already handled", () => {
    const trigger = document.createElement("button")
    trigger.addEventListener("keydown", (e) => e.preventDefault())
    document.body.appendChild(trigger)
    press(trigger, { key: "ArrowDown", code: "ArrowDown" })
    expect(next).not.toHaveBeenCalled()
  })

  it("does not repeat Take or Black while a key is held", () => {
    press(document.body, { code: "Space", key: " ", repeat: true })
    press(document.body, { code: "KeyB", key: "b", repeat: true })
    expect(take).not.toHaveBeenCalled()
    expect(black).not.toHaveBeenCalled()
    press(document.body, { code: "KeyB", key: "b" })
    expect(black).toHaveBeenCalledTimes(1)
  })

  it("ignores typing in a field", () => {
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyB", key: "b" })
    press(input, { code: "Space", key: " " })
    expect(black).not.toHaveBeenCalled()
    expect(take).not.toHaveBeenCalled()
  })
})

describe("Take after Clear preview", () => {
  const verse: Verse = {
    id: 1,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "John",
    chapter: 3,
    verse: 16,
    text: "For God so loved the world",
  }
  let stop: () => void
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    )
    document.body.innerHTML = ""
    useBroadcastStore.setState({ isDesignerOpen: false })
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.getState().setLive(null, 0)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root.render(<PreviewPanel />))
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it.each([
    ["Space", { code: "Space", key: " " }],
    ["Enter", { code: "Enter", key: "Enter" }],
  ])("airs nothing on %s once the cued verse is cleared", (_, key) => {
    act(() => scheduleActions.cueVerse(verse, "John 3:16"))
    expect(useBroadcastStore.getState().preview).not.toBeNull()

    act(() => host.querySelector<HTMLButtonElement>('[title="Clear preview"]')!.click())
    act(() => press(document.body, key))

    expect(useBroadcastStore.getState().program).toBeNull()
    expect(useScheduleStore.getState().liveItem).toBeNull()
  })
})
