// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { outputs } from "@/engine/outputs"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import { TopBar } from "./top-bar"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  island.reset()
  useUiStore.setState({ screens: null })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() => root.render(<TopBar />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  island.reset()
})

const screens = () => host.querySelector<HTMLButtonElement>('[data-tour="screens"]')!

describe("the Screens button", () => {
  it("opens the Screens dialog as usual", () => {
    expect(screens().title).toBe("Screens")
    act(() => screens().click())
    expect(useUiStore.getState().screens).toBe("themes")
  })

  it("shows a lost screen and opens the Output tab until it is back", () => {
    act(() =>
      island.setScreenLost([
        { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
      ]),
    )
    expect(screens().title).toBe("Screens: a screen is disconnected")
    expect(screens().textContent).toContain("a screen is disconnected")
    expect(screens().querySelector(".text-warning")).not.toBeNull()
    act(() => screens().click())
    expect(useUiStore.getState().screens).toBe("output")

    act(() => island.setScreenLost(null))
    expect(screens().title).toBe("Screens")
    expect(screens().querySelector(".text-warning")).toBeNull()
  })
})

describe("Retry on the room stays hidden notice", () => {
  it("moves focus to Screens when no Program panel is on the desk", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "set_live_output" ? Promise.reject(new Error("refused")) : Promise.resolve(null),
    )
    const stop = startKeymap()
    const press = (el: Element, key: string, code = key) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }))
    try {
      await act(() => outputs.toggle("live"))
      const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!
      press(document.activeElement ?? document.body, "Tab")
      retry.focus()
      retry.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }))
      await act(async () => {
        press(retry, " ", "Space")
        retry.click()
      })
      expect(retry.isConnected).toBe(false)
      expect(document.activeElement).toBe(screens())
    } finally {
      stop()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    }
  })
})

describe("Blank screen", () => {
  const blank = () => host.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="B"]')!

  afterEach(() => useOutputStore.setState({ outputOpen: false, retainedOnAir: false }))

  it("clears a frame the room screen kept across a reload", () => {
    useBroadcastStore.setState({
      program: null,
      programMedia: null,
      programSlide: null,
      programCountdown: null,
      preBlackProgram: null,
      preBlackMedia: null,
      preBlackSlide: null,
    })
    expect(blank().disabled).toBe(true)
    // Program here is empty, but the open room screen still shows a verse.
    act(() => useOutputStore.setState({ outputOpen: true, retainedOnAir: true }))
    expect(blank().disabled).toBe(false)
    vi.mocked(invoke).mockClear()
    act(() => blank().click())
    expect(invoke).toHaveBeenCalledWith("set_live_output", {
      payload: expect.objectContaining({ verse: null, media: null, slide: null, countdown: null }),
    })
  })
})
