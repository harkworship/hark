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

  it("leaves both keys alone when the conflict is dismissed", () => {
    act(() => change("Blank screen").click())
    press({ code: "KeyK", key: "k", ctrlKey: true })
    act(() => button("Keep both as they were").click())
    expect(useSettingsStore.getState().hotkeys).toEqual({})
    expect(host.textContent).not.toContain("already does")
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
