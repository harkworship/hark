// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { desks } from "@/desks/store"
import { search } from "@/search/store"
import { scheduleActions } from "@/stores/schedule-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { island } from "./island"
import { keepFocus, startKeymap } from "./keymap"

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

  it("doesn't hand Space to a control a click moves focus to after the tabbed one went alone", () => {
    const gone = button()
    tabTo(gone)
    gone.remove()
    // A webview that doesn't focus a clicked button: the click leaves tabbedTo as it was.
    const clicked = button()
    const to = button()
    keepFocus(to, clicked)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("doesn't hand Space on when the tabbed control stays and a clicked one went", () => {
    const stays = button()
    tabTo(stays)
    stays.blur()
    // A webview that doesn't focus a clicked button: the click leaves tabbedTo on the control that stays.
    const clicked = button()
    const to = button()
    clicked.remove()
    keepFocus(to, clicked)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("eats one Space or Enter on the page after the tabbed control went with its press", () => {
    for (const key of [
      { code: "Space", key: " " },
      { code: "Enter", key: "Enter" },
    ]) {
      take.mockClear()
      const b = button()
      tabTo(b)
      press(b, key)
      b.remove()
      const first = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...key })
      document.body.dispatchEvent(first)
      expect(take).not.toHaveBeenCalled()
      expect(first.defaultPrevented).toBe(true)
      // The next press Takes.
      press(document.body, key)
      expect(take).toHaveBeenCalledTimes(1)
    }
  })

  it("forgets the control the last press went to when the keymap stops and starts again", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    stop()
    stop = startKeymap()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a click follows the tabbed control going", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("keeps Space on a tabbed control that stays through a click elsewhere", () => {
    const b = button()
    tabTo(b)
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    press(b, { code: "Space", key: " " })
    expect(take).not.toHaveBeenCalled()
  })

  it("takes on Space from the page when a click took focus off a tabbed control that stays", () => {
    const b = button()
    tabTo(b)
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.blur()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space after a clicked button went, since nobody tabbed to it", () => {
    const b = button()
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    b.focus()
    b.remove()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space from a control that isn't the page after the tabbed one went", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    b.remove()
    const div = document.createElement("div")
    document.body.appendChild(div)
    press(div, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("doesn't hand Space on when no control is named as the one that went", () => {
    const gone = button()
    tabTo(gone)
    gone.remove()
    const to = button()
    keepFocus(to, null)
    press(to, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on the first Space after a dialog with a tabbed field in it closes", () => {
    // Tab moves to a field in the finder, Enter there sends the find to Preview
    // and the finder closes, taking the field with it.
    const field = document.createElement("input")
    document.body.appendChild(field)
    tabTo(field)
    press(field, { code: "Enter", key: "Enter" })
    field.remove()
    press(document.body, { code: "Space", key: " " })
    expect(take).toHaveBeenCalledTimes(1)
  })

  it("takes on Space when a tabbed button went after another key, not with its press", () => {
    const b = button()
    tabTo(b)
    press(b, { code: "Space", key: " " })
    press(b, { key: "a", code: "KeyA" })
    b.remove()
    press(document.body, { code: "Space", key: " " })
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

  it("shows the heard item on Shift+Enter and never takes Preview with it", () => {
    island.reset()
    press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(take).not.toHaveBeenCalled()

    const show = vi.fn()
    island.hear({
      key: "v",
      seq: 1,
      kind: "verse",
      title: "John 3:16",
      text: "",
      preview: vi.fn(),
      show,
    })
    press(document.body, { code: "Enter", key: "Enter", shiftKey: true })
    expect(show).toHaveBeenCalledTimes(1)
    expect(take).not.toHaveBeenCalled()
    island.reset()
  })
})

describe("desk keys", () => {
  let stop: () => void

  beforeEach(() => {
    document.body.innerHTML = ""
    desks.reset()
    island.reset()
    stop = startKeymap()
  })

  afterEach(() => {
    stop()
    desks.reset()
    island.reset()
  })

  it("switches desks on ⌥1 to ⌥9 by key code, so a Mac's ¡ still works", () => {
    press(document.body, { code: "Digit3", key: "£", altKey: true })
    expect(desks.get().activeId).toBe("sermon")
    press(document.body, { code: "Digit1", key: "¡", altKey: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("leaves ⌥ numbers alone with other modifiers or while held", () => {
    press(document.body, { code: "Digit2", key: "2", altKey: true, ctrlKey: true })
    press(document.body, { code: "Digit2", key: "@", altKey: true, shiftKey: true })
    press(document.body, { code: "Digit2", key: "™", altKey: true, repeat: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("starts and saves an edit on ⌥E, and Esc throws it away", () => {
    press(document.body, { code: "KeyE", key: "´", altKey: true })
    expect(desks.get().edit).not.toBeNull()
    desks.removePiece("heard")
    press(document.body, { code: "KeyE", key: "´", altKey: true })
    expect(desks.get().edit).toBeNull()
    expect(desks.get().desks[0]!.pieces.heard).toBeUndefined()

    press(document.body, { code: "KeyE", key: "´", altKey: true })
    desks.removePiece("search")
    press(document.body, { key: "Escape", code: "Escape" })
    expect(desks.get().edit).toBeNull()
    expect(desks.get().desks[0]!.pieces.search).toBeDefined()
  })

  it("puts focus on the desk button when Esc leaves edit layout", async () => {
    const deskButton = document.createElement("button")
    deskButton.dataset.deskButton = ""
    document.body.appendChild(deskButton)
    desks.startEdit()
    press(document.body, { key: "Escape", code: "Escape" })
    await new Promise((r) => requestAnimationFrame(r))
    expect(document.activeElement).toBe(deskButton)
  })

  it("keeps the edit when Esc closes an open popover first", () => {
    desks.startEdit()
    const pop = document.createElement("div")
    pop.setAttribute("role", "dialog")
    const keep = document.createElement("button")
    pop.appendChild(keep)
    document.body.appendChild(pop)
    press(keep, { key: "Escape", code: "Escape" })
    expect(desks.get().edit).not.toBeNull()
  })

  it("does not switch desks from a text field", () => {
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "Digit2", key: "™", altKey: true })
    expect(desks.get().activeId).toBe("main")
  })

  it("opens the finder on the command key and K, even from a text field", () => {
    search.reset()
    const input = document.createElement("input")
    document.body.appendChild(input)
    press(input, { code: "KeyK", key: "k", ctrlKey: true })
    expect(search.get().open).toBe("finder")
    search.reset()
    press(document.body, { code: "KeyK", key: "k", metaKey: true })
    expect(search.get().open).toBe("finder")
  })

  it("leaves the command key and K to an open dialog", () => {
    search.reset()
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const input = document.createElement("input")
    dialog.appendChild(input)
    document.body.appendChild(dialog)
    press(input, { code: "KeyK", key: "k", ctrlKey: true })
    expect(search.get().open).toBeNull()
  })
})
