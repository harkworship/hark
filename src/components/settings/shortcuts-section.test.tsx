// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startKeymap } from "@/engine/keymap"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useSettingsStore } from "@/stores/settings-store"
import { chooseKey, useSettingsDialogStore } from "@/lib/settings-dialog"
import { ShortcutsSection } from "./shortcuts-section"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void
const black = vi.fn<() => void>()

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  useSettingsStore.setState({ hotkeys: {} })
  useSettingsDialogStore.setState({ changingKey: null })
  black.mockClear()
  useBroadcastStore.setState({ toggleBlack: black })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  stop = startKeymap()
  act(() => root.render(<ShortcutsSection />))
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  host.remove()
})

const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  )!
const change = (action: string) => button(`Change the key for ${action}`)

function press(init: KeyboardEventInit, target: Element = document.body) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
  act(() => void target.dispatchEvent(e))
  return e
}

describe("Shortcuts section", () => {
  it("lists the live key of each action", () => {
    expect(host.textContent).toContain("Blank screen")
    expect(host.textContent).toMatch(/Ctrl K/)
    expect(host.textContent).toMatch(/Ctrl J/)
  })

  it("records the next key, which does not reach the keymap, and the new key works", () => {
    act(() => change("Blank screen").click())
    expect(host.textContent).toContain("Press the new key")
    // B is the old key. While recording, it is taken as the new one.
    press({ code: "KeyH", key: "h" })
    expect(black).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().hotkeys).toEqual({ blank: "KeyH" })
    expect(host.textContent).not.toContain("Press the new key")

    press({ code: "KeyB", key: "b" })
    expect(black).not.toHaveBeenCalled()
    press({ code: "KeyH", key: "h" })
    expect(black).toHaveBeenCalledTimes(1)
  })

  it("cancels on Esc and keeps the old key", () => {
    act(() => change("Blank screen").click())
    const esc = press({ code: "Escape", key: "Escape" })
    expect(esc.defaultPrevented).toBe(true)
    expect(host.textContent).not.toContain("Press the new key")
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    press({ code: "KeyB", key: "b" })
    expect(black).toHaveBeenCalledTimes(1)
  })

  it("comes back to Change after each recording, so the next Space there is not Take", () => {
    const record = (init: KeyboardEventInit) => {
      act(() => change("Blank screen").click())
      act(() => (document.activeElement as HTMLElement).blur())
      press(init)
      expect(document.activeElement, init.code).toBe(change("Blank screen"))
    }
    record({ code: "KeyH", key: "h" })
    record({ code: "Escape", key: "Escape" })
    // Find a hymn or song has this one already.
    record({ code: "KeyK", key: "k", ctrlKey: true })
  })

  it("waits for a whole new key press, not a held key or Shift on its own", () => {
    act(() => change("Blank screen").click())
    press({ code: "Enter", key: "Enter", repeat: true })
    press({ code: "KeyH", key: "h", repeat: true })
    press({ code: "ShiftLeft", key: "Shift", shiftKey: true })
    press({ code: "ControlLeft", key: "Control", ctrlKey: true })
    expect(host.textContent).toContain("Press the new key")
    expect(host.querySelector('[role="alert"]')).toBeNull()
    press({ code: "KeyH", key: "H", shiftKey: true })
    expect(useSettingsStore.getState().hotkeys).toEqual({ blank: "Shift+KeyH" })
  })

  it("asks for another key when Hark can't use the one pressed", () => {
    act(() => change("Blank screen").click())
    press({ code: "", key: "Unidentified" })
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      "Hark can't use that key. Press a letter, number, arrow or function key.",
    )
    expect(host.textContent).toContain("Press the new key")
    press({ code: "KeyH", key: "h" })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(useSettingsStore.getState().hotkeys).toEqual({ blank: "KeyH" })
  })

  it("stops recording on Cancel, and the next key does its own job", () => {
    act(() => change("Blank screen").click())
    act(() => button("Cancel changing Blank screen").click())
    expect(host.textContent).not.toContain("Press the new key")
    press({ code: "KeyB", key: "b" })
    expect(black).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().hotkeys).toEqual({})
  })

  it("says why a key Hark keeps is refused, and stays recording", () => {
    act(() => change("Blank screen").click())
    press({ code: "Tab", key: "Tab" })
    expect(host.textContent).toContain("Tab moves between controls")
    press({ code: "KeyC", key: "c", ctrlKey: true })
    expect(host.textContent).toContain("copies, pastes")
    press({ code: "Digit2", key: "™", altKey: true })
    expect(host.textContent).toContain("go to a desk")
    expect(host.textContent).toContain("Press the new key")
    expect(useSettingsStore.getState().hotkeys).toEqual({})
  })

  it("names the action in a conflict and swaps on request", () => {
    act(() => change("Blank screen").click())
    press({ code: "KeyK", key: "k", ctrlKey: true })
    expect(host.textContent).toContain("already does “Find a hymn or song”")
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    act(() => button("Swap them").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({
      blank: "Mod+KeyK",
      findSong: "KeyB",
    })
  })

  it("waits for Clear's key when the island sends the operator here, and says it has none till then", () => {
    act(() => useSettingsStore.setState({ hotkeys: { findSong: "KeyC" } }))
    expect(change("Clear the words").closest("div")!.textContent).toContain("No key")
    act(() => chooseKey("clear"))
    expect(host.textContent).toContain("Press the new key")
    expect(document.activeElement).toBe(button("Cancel changing Clear the words"))
    press({ code: "KeyX", key: "x" })
    expect(useSettingsStore.getState().hotkeys).toEqual({ findSong: "KeyC", clear: "KeyX" })
    expect(host.textContent).not.toContain("No key")
  })

  it("gives Clear the C another action had, which goes back to its own key", () => {
    act(() => useSettingsStore.setState({ hotkeys: { findSong: "KeyC" } }))
    act(() => change("Clear the words").click())
    press({ code: "KeyC", key: "c" })
    expect(host.textContent).toContain("Swapping puts that back on Ctrl K.")
    act(() => button("Swap them").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({})
  })

  it("leaves both keys alone when the conflict is dismissed", () => {
    act(() => change("Blank screen").click())
    press({ code: "KeyK", key: "k", ctrlKey: true })
    act(() => button("Keep both as they were").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    expect(host.textContent).not.toContain("already does")
  })

  it("never leaves two actions on one key when one of a swapped pair is reset", () => {
    act(() => useSettingsStore.setState({ hotkeys: { blank: "Mod+KeyK", findSong: "KeyB" } }))
    act(() => button("Reset Find a hymn or song").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    expect(host.textContent).toContain("“Blank screen” is back on B too.")
    press({ code: "KeyK", key: "k", ctrlKey: true })
    expect(black).not.toHaveBeenCalled()
  })

  it("puts back only the keys a reset has to, however many had moved round", () => {
    act(() =>
      useSettingsStore.setState({
        hotkeys: { blank: "Mod+KeyK", findSong: "Mod+KeyL", openLibrary: "KeyB", help: "KeyG" },
      }),
    )
    act(() => button("Reset Find a hymn or song").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({ help: "KeyG" })
    expect(host.textContent).toMatch(
      /“Blank screen” is back on B too\. “Open the library.*” is back on Ctrl ?L too\./,
    )
  })

  it("resets one key, and all of them", () => {
    act(() => useSettingsStore.setState({ hotkeys: { blank: "KeyH", help: "KeyG" } }))
    expect(button("Reset all").disabled).toBe(false)
    act(() => button("Reset Blank screen").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({ help: "KeyG" })
    act(() => button("Reset all").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    expect(button("Reset all").disabled).toBe(true)
  })
})
