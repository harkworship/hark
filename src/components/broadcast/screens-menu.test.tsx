// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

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
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(() => Promise.resolve([])),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
  currentMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { mainSwitch } from "@/engine/main-switch"
import { useStageStore } from "@/lib/stage-sync"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { useOutputStore } from "@/stores/output-store"
import { useUiStore } from "@/stores/ui-store"
import { ScreensMenu } from "./screens-menu"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  island.reset()
  useOutputStore.setState({ outputOpen: false, stageOpen: false })
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useStageStore.setState({ message: "" })
  useUiStore.setState({ screens: null, screensMenu: true })
  useNdiFeeds.setState((s) => ({
    audience: { ...s.audience, on: false, unknown: false, error: null, failed: undefined },
  }))
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  mainSwitch.keepOn()
  act(() => root.unmount())
  host.remove()
  island.reset()
  vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
})

async function openMenu() {
  await act(async () =>
    root.render(
      <ScreensMenu>
        <button type="button">Screens</button>
      </ScreensMenu>,
    ),
  )
  await act(async () => {})
}

const menu = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]')!
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label,
  )!
/** Radix hands focus back from a timer once the menu has gone. */
const afterClose = () => act(() => new Promise<void>((r) => setTimeout(r, 0)))
const typeInto = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const press = async (el: Element, key: string) =>
  act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })))

describe("the Screens menu", () => {
  it("names a Windows display as the operator knows it, not by its slot", async () => {
    const display = {
      name: "\\\\.\\DISPLAY2",
      position: { x: 0, y: 0 },
      size: { width: 1920, height: 1080 },
    }
    useOutputStore.setState((s) => ({
      outputOpen: true,
      shownOn: { ...s.shownOn, live: display },
    }))
    onTestFinished(() =>
      useOutputStore.setState((s) => ({ shownOn: { ...s.shownOn, live: null } })),
    )
    await openMenu()
    const [main] = [...menu().querySelectorAll("li")].map((li) => li.textContent)
    expect(main).toContain("On · Display 2")
  })

  it("lists each screen with its status and counts what is on", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openMenu()
    expect(menu().textContent).toContain("Screens")
    expect(menu().textContent).toContain("1 of 3 on")
    expect(menu().textContent).not.toContain("problem")
    const rows = [...menu().querySelectorAll("li")].map((li) => li.textContent)
    expect(rows[0]).toContain("Main screen")
    expect(rows[0]).toContain("On")
    expect(rows[1]).toContain("Stage screen")
    expect(rows[1]).toContain("Off")
    expect(rows[2]).toContain("NDI stream")
    expect(rows[2]).toContain("Off · ")
    for (const id of ["main", "stage", "ndi"]) {
      expect(document.querySelector(`[role="switch"][aria-labelledby="menu-${id}"]`)).toBeTruthy()
    }
  })

  it("says the main screen is blanked, not on air, while Blank holds a verse", async () => {
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.getState().setProgram({ reference: "John 11:35", segments: [] })
    await openMenu()
    const main = () => menu().querySelector("li")!.textContent
    expect(main()).toContain("On air")

    await act(async () => useBroadcastStore.getState().toggleBlack())
    expect(main()).toContain("Blanked")
    expect(main()).not.toContain("On air")
  })

  it("explains a lost screen and opens Set up on it", async () => {
    island.setScreenLost([
      { screen: "stage", name: "Samsung TV", onScreen: null, kept: false, why: "missing" },
    ])
    await openMenu()
    expect(menu().textContent).toContain("1 of 3 on")
    expect(menu().textContent).toContain("1 problem")
    expect(menu().textContent).toContain("Samsung TV went away. Check the cable at the laptop")
    expect(menu().textContent).toContain("at the stage screen")
    await act(async () => button("Choose another display").click())
    expect(useUiStore.getState().screens).toBe("stage")
    expect(useUiStore.getState().screensMenu).toBe(false)
  })

  it("shows why NDI did not start and opens Set up on NDI", async () => {
    useNdiFeeds.setState((s) => ({
      audience: { ...s.audience, error: "port in use", failed: "start" },
    }))
    await openMenu()
    expect(menu().textContent).toContain("NDI couldn't start:")
    await act(async () => button("Set up NDI").click())
    expect(useUiStore.getState().screens).toBe("ndi")
  })

  it("says when it can't tell whether NDI is still sending", async () => {
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, unknown: true } }))
    await openMenu()
    expect(menu().textContent).toContain("Hark can't tell whether NDI is still sending.")
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, unknown: false } }))
  })

  it("asks before turning the main screen off", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "live_output_is_open" ? true : null),
    )
    useOutputStore.setState({ outputOpen: true })
    await openMenu()
    vi.mocked(invoke).mockClear()
    await act(async () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="menu-main"]')!.click(),
    )
    expect(menu().textContent).toContain("Turn off the main screen?")
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(false)
    await act(async () => button("Turn off").click())
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(true)
    // The ask went with its buttons, so focus is on the Main switch, not the page.
    expect(document.activeElement).toBe(
      document.querySelector('[role="switch"][aria-labelledby="menu-main"]'),
    )
  })

  it("keeps the menu open when Esc answers the ask", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openMenu()
    await act(async () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="menu-main"]')!.click(),
    )
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })
    expect(menu().textContent).not.toContain("Turn off the main screen?")
    expect(useUiStore.getState().screensMenu).toBe(true)
  })

  it("sends the stage message only on Enter, and clears it", async () => {
    useOutputStore.setState({ stageOpen: true })
    await openMenu()
    const input = document.getElementById("screens-menu-message") as HTMLInputElement
    expect(menu().textContent).toContain("Press Enter to send it to the stage.")
    expect(button("Clear")).toBeUndefined()

    await typeInto(input, "Wrap up in 2 minutes")
    expect(useStageStore.getState().message).toBe("")

    await press(input, "Enter")
    expect(useStageStore.getState().message).toBe("Wrap up in 2 minutes")
    expect(menu().textContent).toContain("Sent to the stage screen. Press Enter to send a change.")

    await typeInto(input, "Wrap up now")
    expect(useStageStore.getState().message).toBe("Wrap up in 2 minutes")
    expect(menu().textContent).toContain("Press Enter to send the change.")

    await act(async () => button("Clear").click())
    expect(useStageStore.getState().message).toBe("")
    expect(input.value).toBe("")
    // The button went with the message, so focus stays in the menu.
    expect(document.activeElement).toBe(input)
  })

  it("says a message waits when the stage screen is off", async () => {
    await openMenu()
    const input = document.getElementById("screens-menu-message") as HTMLInputElement
    await typeInto(input, "Wrap up")
    await press(input, "Enter")
    expect(menu().textContent).toContain("Saved. The stage shows it when the stage screen is on.")
    expect(menu().textContent).not.toContain("Sent to the stage screen")
  })

  it("says a message waits while the stage display is lost", async () => {
    useOutputStore.setState({ stageOpen: true })
    island.setScreenLost([
      { screen: "stage", name: "Samsung TV", onScreen: null, kept: false, why: "missing" },
    ])
    useStageStore.setState({ message: "Wrap up" })
    await openMenu()
    expect(menu().textContent).toContain("Saved. The stage shows it when the stage screen is on.")
  })

  it("offers Try again when Hark couldn't confirm the screen moved", async () => {
    island.setScreenLost([
      { screen: "live", name: "Epson", onScreen: null, kept: false, why: "unconfirmed" },
    ])
    await openMenu()
    expect(menu().textContent).toContain(
      "Epson is connected, but Hark couldn't confirm the projector is showing on it.",
    )
    expect(menu().textContent).not.toContain("comes back by itself")
    expect(button("Try again")).toBeTruthy()
  })

  it("shows a failed NDI stop as a problem, with a way to stop it again", async () => {
    useNdiFeeds.setState((s) => ({
      audience: { ...s.audience, on: true, error: "timed out", failed: "stop" },
    }))
    await openMenu()
    expect(menu().textContent).toContain("1 problem")
    expect(menu().textContent).toContain("Couldn't stop")
    expect(menu().textContent).toContain("NDI couldn't stop, so it may still be sending")
    vi.mocked(invoke).mockClear()
    await act(async () => button("Try stopping again").click())
    await act(async () => {})
    expect(document.activeElement).toBe(
      document.querySelector('[role="switch"][aria-labelledby="menu-ndi"]'),
    )
    expect(vi.mocked(invoke).mock.calls.some(([c]) => String(c).includes("ndi"))).toBe(true)
  })

  it("starts the draft from the message on the stage", async () => {
    useStageStore.setState({ message: "Five minutes" })
    await openMenu()
    expect((document.getElementById("screens-menu-message") as HTMLInputElement).value).toBe(
      "Five minutes",
    )
  })

  it("opens Set up screens on Main, or on the first screen with a problem", async () => {
    await openMenu()
    await act(async () => button("Set up screens").click())
    expect(useUiStore.getState().screens).toBe("main")
    expect(useUiStore.getState().screensMenu).toBe(false)

    useUiStore.setState({ screens: null, screensMenu: true })
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, unknown: true } }))
    await act(async () => {})
    await act(async () => button("Set up screens").click())
    expect(useUiStore.getState().screens).toBe("ndi")
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, unknown: false } }))
  })

  it("gives focus back to Screens when Esc closes it", async () => {
    await openMenu()
    expect(menu().contains(document.activeElement)).toBe(true)
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })
    await afterClose()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(button("Screens"))
  })

  it("turns the NDI stream on from its switch", async () => {
    await openMenu()
    await act(async () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="menu-ndi"]')!.click(),
    )
    expect(useNdiStore.getState().audience.enabled).toBe(true)
    await act(async () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="menu-ndi"]')!.click(),
    )
  })

  it("opens the Alert window from its own row, and sends nothing", async () => {
    await openMenu()
    const row = [...menu().querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Alert the room"),
    )!
    expect(row.getAttribute("aria-keyshortcuts")).toBe("A")
    act(() => row.click())
    expect(useUiStore.getState()).toMatchObject({ alertOpen: true, screensMenu: false })
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "set_alert")).toEqual([])
    useUiStore.getState().closeAlert()
  })
})
