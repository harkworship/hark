// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { invoke } from "@tauri-apps/api/core"
import { HARK_LOOK } from "@/lib/alert"
import { useAlerts } from "@/stores/alert-store"
import { AlertsPane } from "./alerts-pane"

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
  }
})
beforeEach(async () => {
  useAlerts.setState(useAlerts.getInitialState(), true)
  vi.mocked(invoke).mockClear()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root.render(<AlertsPane />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const look = () => useAlerts.getState().look
const named = (name: string) =>
  [...host.querySelectorAll<HTMLElement>("button, label")].find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name),
  )!
const click = (name: string) => act(async () => named(name).click())
const tab = (name: string) =>
  act(
    async () =>
      void named(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })),
  )
const sent = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "set_alert")

describe("Alerts in Set up screens", () => {
  it("changes the look at once, and sends nothing to the room", async () => {
    await click("Sun")
    expect(look()).toMatchObject({ band: "#ffd23f", colour: "#000000" })
    expect(named("Sun").getAttribute("aria-pressed")).toBe("true")
    await click("Box")
    expect(look().shape).toBe("box")
    expect(sent()).toEqual([])
  })

  it("warns when the words are hard to read on their band", async () => {
    const warning = () => host.querySelector('[role="status"]')!.textContent
    expect(warning()).toBe("")
    act(() => useAlerts.getState().setLook({ band: "#ffd23f" }))
    expect(warning()).toBe("Hard to read from the back. Try black words.")
  })

  it("offers speed and trips only for words that can move", async () => {
    await tab("Movement")
    expect(host.textContent).toContain("Times across")
    await click("Till I remove it")
    expect(look().times).toBe(0)
    expect(host.textContent).toContain("Moves until you press Shift A")
    await click("Stay still")
    expect(look().motion).toBe("still")
    expect(host.textContent).not.toContain("Times across")
  })

  it("plays one trip in the picture, then stops by itself", async () => {
    vi.useFakeTimers()
    await tab("Movement")
    const moving = () => host.querySelector<HTMLElement>("[data-alert-band] span")!.style.transform
    expect(moving()).toBe("")
    await click("Play it here")
    expect(moving()).toContain("translateX")
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(moving()).toBe("")
    expect(named("Play it here")).toBeTruthy()
    expect(sent()).toEqual([])
  })

  it("sets where it shows and when it leaves, and says who does not see it", async () => {
    await tab("Place and time")
    await click("Bottom")
    await click("1 min")
    expect(look()).toEqual({ ...HARK_LOOK, place: "bottom", leaves: 60 })
    expect(host.textContent).toContain("Not on the NDI stream")
  })
})
