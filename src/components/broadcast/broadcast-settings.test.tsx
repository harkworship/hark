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
const { display, monitors } = vi.hoisted(() => {
  const display = (name: string, x: number) => ({
    name,
    position: { x, y: 0 },
    size: { width: 1920, height: 1080 },
    scaleFactor: 1,
  })
  // The projector at index 1 was unplugged, so the TV moved up into its place.
  const monitors = { list: [display("Built-in Display", 0), display("Samsung TV", 3840)] }
  return { display, monitors }
})
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(() => Promise.resolve(monitors.list)),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { startScreenWatch, WATCH_MS } from "@/engine/screen-watch"
import { useOutputStore } from "@/stores/output-store"
import { BroadcastSettings } from "./broadcast-settings"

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
  monitors.list = [display("Built-in Display", 0), display("Samsung TV", 3840)]
  island.reset()
  useOutputStore.setState({ monitorIndex: 1, monitor: null, stageMonitor: null, outputOpen: true })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  island.reset()
})

async function openScreens() {
  await act(async () =>
    root.render(<BroadcastSettings open onOpenChange={() => {}} tab="output" />),
  )
  await act(async () => {})
}

const roomPicker = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="select-trigger"]')][0]

describe("the Screens dialog", () => {
  it("shows a lost display as not found, not the one in its old place", async () => {
    island.setScreenLost([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
    ])
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector not found")
    expect(roomPicker().textContent).not.toContain("Samsung TV")
  })

  it("shows the chosen display while nothing is lost", async () => {
    await openScreens()
    expect(roomPicker().textContent).toContain("Samsung TV")
  })

  it("follows the chosen display when the watch moves its place, and reads the list again", async () => {
    const LAPTOP = display("Built-in Display", 0)
    const PROJECTOR = display("Epson Projector", 1920)
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, TV, PROJECTOR]
    useOutputStore.setState({ monitorIndex: 2, monitor: PROJECTOR })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector")

    // The TV is unplugged. The watch finds the projector at index 1 and keeps
    // that, while the dialog still holds the list with the TV at index 1.
    monitors.list = [LAPTOP, PROJECTOR]
    await act(async () => useOutputStore.setState({ monitorIndex: 1, monitor: { ...PROJECTOR } }))
    await act(async () => {})
    expect(roomPicker().textContent).toContain("Epson Projector")
    expect(roomPicker().textContent).not.toContain("Samsung TV")

    await act(async () => {
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const names = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
    expect(names.some((n) => n?.includes("Samsung TV"))).toBe(false)
  })

  it("shows the display again when it comes back while the dialog is open", async () => {
    const LAPTOP = display("Built-in Display", 0)
    const PROJECTOR = display("Epson Projector", 1920)
    monitors.list = [LAPTOP, PROJECTOR]
    useOutputStore.setState({ monitorIndex: 1, monitor: PROJECTOR, outputOpen: true })
    // The backend shows the room screen on the projector and says it is open.
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "show_live_output"
          ? { chosen: true, display: PROJECTOR, index: 1, on: PROJECTOR }
          : cmd === "live_output_is_open"
            ? true
            : null,
      ),
    )
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const stop = startScreenWatch()
    try {
      await act(async () => {})
      // The projector's cable is pulled. Screens opens with a list that lacks it.
      monitors.list = [LAPTOP]
      await act(async () => vi.advanceTimersByTimeAsync(WATCH_MS))
      await openScreens()
      expect(roomPicker().textContent).toContain("Epson Projector not found")

      // The cable goes back in. The watch moves the window back without
      // changing the choice, since the projector is at the same place.
      monitors.list = [LAPTOP, PROJECTOR]
      await act(async () => vi.advanceTimersByTimeAsync(WATCH_MS))
      await act(async () => {})
      expect(island.get().screenLost).toBeNull()
      expect(roomPicker().textContent).toContain("Epson Projector")
      expect(roomPicker().textContent).not.toContain("not found")
    } finally {
      stop()
      vi.useRealTimers()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    }
  })

  it("shows a closed screen's unplugged display as not found, not the one in its place", async () => {
    // The projector was chosen at index 1, then unplugged while the room
    // screen was closed. The TV now sits at index 1.
    useOutputStore.setState({
      monitorIndex: 1,
      monitor: display("Epson Projector", 1920),
      outputOpen: false,
    })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector not found")
    expect(roomPicker().textContent).not.toContain("Samsung TV")
  })

  it("finds the chosen projector when it comes back on another port", async () => {
    monitors.list = [
      display("Built-in Display", 0),
      display("Samsung TV", 1920),
      display("Epson Projector", 3840),
    ]
    useOutputStore.setState({
      monitorIndex: 1,
      monitor: { ...display("Epson Projector", 1920), nameUnique: true },
      outputOpen: false,
    })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector")
    expect(roomPicker().textContent).not.toContain("not found")
  })

  it("won't take a moved display by a name it shared at the pick", async () => {
    // Two Epsons were connected at the pick. The picked one is gone, and the
    // other is the only one with the name now.
    monitors.list = [display("Built-in Display", 0), display("Epson Projector", 3840)]
    useOutputStore.setState({
      monitorIndex: 1,
      monitor: { ...display("Epson Projector", 1920), nameUnique: false },
      outputOpen: false,
    })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector not found")
  })

  it("won't guess between two displays with the chosen name after it moved", async () => {
    monitors.list = [
      display("Built-in Display", 0),
      display("Epson Projector", 3840),
      display("Epson Projector", 5760),
    ]
    useOutputStore.setState({
      monitorIndex: 1,
      monitor: display("Epson Projector", 1920),
      outputOpen: false,
    })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector not found")
  })
})

describe("picking in the Screens dialog", () => {
  /** Open the room picker and choose the option with this name. */
  async function choose(name: string) {
    const trigger = roomPicker()
    await act(async () => {
      trigger.focus()
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.includes(name),
    )!
    await act(async () => option.click())
    await act(async () => {})
  }

  it("refuses a display that left while the menu was open, not the one in its old place", async () => {
    const LAPTOP = display("Built-in Display", 0)
    const PROJECTOR = display("Epson Projector", 1920)
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ monitorIndex: 0, outputOpen: false })
    await openScreens()

    // The projector is unplugged while the menu shows it at index 1, where
    // the TV is now.
    monitors.list = [LAPTOP, TV]
    await choose("Epson Projector")
    expect(useOutputStore.getState().monitorIndex).toBe(0)

    // The menu is read again, so the gone display isn't offered.
    await act(async () => {
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const names = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
    expect(names.some((n) => n?.includes("Samsung TV"))).toBe(true)
    expect(names.some((n) => n?.includes("Epson Projector"))).toBe(false)
  })

  it("moves to the picked display wherever it is in the list now", async () => {
    const LAPTOP = display("Built-in Display", 0)
    const PROJECTOR = display("Epson Projector", 1920)
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ monitorIndex: 0, outputOpen: false })
    await openScreens()

    monitors.list = [LAPTOP, TV]
    await choose("Samsung TV")
    expect(useOutputStore.getState().monitorIndex).toBe(1)
    // The dialog reads the list again, so index 1 names the TV, not the
    // projector that was at index 1 in the old list.
    expect(roomPicker().textContent).toContain("Samsung TV")
    expect(roomPicker().textContent).not.toContain("Epson Projector")
  })
})

describe("BroadcastSettings", () => {
  it("scrolls its form above the notice row, so notices never cover its controls", async () => {
    act(() => island.notify({ tone: "error", title: "Could not open the output" }))
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} />))

    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
    const notices = content.querySelector<HTMLElement>('[data-slot="dialog-notices"]')!
    const tabs = content.querySelector<HTMLElement>('[data-slot="tabs"]')!
    expect(notices.textContent).toContain("Could not open the output")

    // The dialog doesn't scroll as a whole. Its form scrolls in a body of its own.
    expect(content.className).toMatch(/(^|\s)overflow-hidden(\s|$)/)
    expect(content.className).toMatch(/(^|\s)flex-col(\s|$)/)
    expect(tabs.className).toMatch(/(^|\s)overflow-y-auto(\s|$)/)
    expect(tabs.className).toMatch(/(^|\s)min-h-0(\s|$)/)
    // The body's negative margins widen it to the dialog's edges. A fixed width
    // would only shift it left, so the column stretches it instead.
    expect(tabs.className).not.toMatch(/(^|\s)w-/)
    // The notices are a row after the body, not in it and not laid over it.
    expect(tabs.contains(notices)).toBe(false)
    expect(notices.parentElement).toBe(content)
    expect(tabs.compareDocumentPosition(notices)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(notices.className).not.toMatch(/(^|\s)(absolute|sticky|fixed)(\s|$)/)
    expect(notices.className).toMatch(/(^|\s)shrink-0(\s|$)/)
  })
})
