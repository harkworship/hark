// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { scheduleActions } from "@/stores/schedule-store"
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

  it("lets a focused button have Space and Enter", () => {
    const button = document.createElement("button")
    document.body.appendChild(button)
    press(button, { code: "Space", key: " " })
    press(button, { code: "Enter", key: "Enter" })
    expect(take).not.toHaveBeenCalled()
  })

  it("takes on Space after a click left focus on a button, until Tab moves it", () => {
    const button = document.createElement("button")
    document.body.appendChild(button)
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    const space = new KeyboardEvent("keydown", {
      code: "Space",
      key: " ",
      bubbles: true,
      cancelable: true,
    })
    button.dispatchEvent(space)
    expect(take).toHaveBeenCalledTimes(1)
    // The webview would click the button for a Space it was let have.
    expect(space.defaultPrevented).toBe(true)

    press(document.body, { key: "Tab" })
    press(button, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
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
