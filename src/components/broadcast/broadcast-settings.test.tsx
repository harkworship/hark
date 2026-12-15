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
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { useStageStore } from "@/lib/stage-sync"
import { useBroadcastStore } from "@/stores"
import { availableMonitors } from "@tauri-apps/api/window"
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

  it("distinguishes two hardware IDs and shows the selected square geometry", async () => {
    const square = { ...display("0x1394", 1920), size: { width: 1080, height: 1080 } }
    monitors.list = [display("0x1394", 0), square]
    useOutputStore.setState({ monitorIndex: 1, monitor: square })
    await openScreens()
    expect(roomPicker().textContent).toContain("Display 2")
    expect(roomPicker().textContent).toContain("1080×1080")
    expect(roomPicker().textContent).toContain("1:1")
    await act(async () => {
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const rows = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
    expect(rows[0]).toContain("Display 1")
    expect(rows[1]).toContain("Display 2")
  })

  it("lets the operator try display shapes in Guides without changing the display or Program", async () => {
    const square = { ...display("0x1394", 1920), size: { width: 1080, height: 1080 } }
    monitors.list = [display("Built-in Display", 0), square]
    useOutputStore.setState({ monitorIndex: 1, monitor: square, outputOpen: true })
    useBroadcastStore.setState({ program: null })
    await openScreens()

    const guides = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Guides"),
    )!
    await act(async () => guides.click())
    expect(document.querySelector('[data-testid="edge-guide"]')).toBeTruthy()
    expect(document.body.textContent).toContain("1080×1080 · 1:1")

    const btn43 = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "4:3",
    )!
    await act(async () => btn43.click())
    expect(btn43.getAttribute("aria-pressed")).toBe("true")
    expect(useOutputStore.getState().monitorIndex).toBe(1)
    expect(useOutputStore.getState().monitor).toEqual(square)
    expect(useBroadcastStore.getState().program).toBeNull()
  })

  it("doesn't show a raw hex hardware ID when a chosen display is missing", async () => {
    monitors.list = [display("Built-in Display", 0)]
    useOutputStore.setState({
      monitorIndex: 1,
      monitor: display("0x1394", 1920),
      outputOpen: false,
    })
    await openScreens()
    expect(roomPicker().textContent).toContain("Chosen display not found")
    expect(roomPicker().textContent).not.toContain("0x1394")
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
  it("keeps the notice row after the body, so notices never cover its controls", async () => {
    act(() => island.notify({ tone: "error", title: "Could not open the output" }))
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} />))

    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
    const notices = content.querySelector<HTMLElement>('[data-slot="dialog-notices"]')!
    expect(notices.textContent).toContain("Could not open the output")
    // A window with fixed content never scrolls.
    expect(content.className).toMatch(/(^|\s)overflow-hidden(\s|$)/)
    const body = [...content.children].find((c) => c !== notices && c.tagName === "DIV")!
    expect(body.querySelector('[class*="overflow-y-auto"]')).toBeNull()
    expect(notices.parentElement).toBe(content)
    expect(notices.className).toMatch(/(^|\s)shrink-0(\s|$)/)
  })
})

describe("the Screens window", () => {
  const sw = (name: string) =>
    document.querySelector<HTMLElement>(`[role="switch"][aria-labelledby="${name}"]`)!
  const titled = (id: string) => document.getElementById(id)?.textContent

  it("has a title and a labelled switch and picker for each screen", async () => {
    await openScreens()
    expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Screens")
    expect(titled("screens-main")).toBe("Main screen")
    expect(titled("screens-stage")).toBe("Stage screen")
    expect(titled("screens-ndi")).toBe("NDI stream")
    for (const id of ["screens-main", "screens-stage", "screens-ndi"]) expect(sw(id)).toBeTruthy()
    expect(document.querySelector('[aria-label="Display for Main screen"]')).toBeTruthy()
    expect(document.querySelector('[aria-label="Display for Stage screen"]')).toBeTruthy()
  })

  it("shows each switch as the screen's open state and toggles through outputs", async () => {
    // The backend says the room screen is open and the stage display is not.
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "live_output_is_open" ? true : null),
    )
    useOutputStore.setState({ outputOpen: true, stageOpen: false })
    await openScreens()
    expect(sw("screens-main").getAttribute("data-state")).toBe("checked")
    expect(sw("screens-stage").getAttribute("data-state")).toBe("unchecked")
    vi.mocked(invoke).mockClear()
    await act(async () => sw("screens-stage").click())
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "show_stage_display")).toBe(true)
    await act(async () => sw("screens-main").click())
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(true)
    vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
  })

  it("starts and stops the NDI stream from its switch", async () => {
    await openScreens()
    expect(sw("screens-ndi").getAttribute("data-state")).toBe("unchecked")
    await act(async () => sw("screens-ndi").click())
    expect(useNdiStore.getState().audience.enabled).toBe(true)
    await act(async () => sw("screens-ndi").click())
    expect(useNdiStore.getState().audience.enabled).toBe(false)
  })

  it("shows a missing NDI library in words, below the name row, with the paths kept in the title", async () => {
    const paths =
      "unable to locate NDI library at sdk/ndi/linux/libndi.so, sdk/ndi/linux/libndi.so.6"
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, error: paths, failed: "start" } }))
    await openScreens()
    const column = document.querySelector<HTMLElement>('[data-screen="2"]')!
    expect(column.textContent).toContain("Didn't start: Hark couldn't find NDI on this computer.")
    expect(column.textContent).not.toContain("sdk/ndi")
    expect(column.querySelector(`[title="${paths}"]`)).toBeTruthy()
    // The name row keeps one line, so the three dividers line up.
    const divider = column.querySelector(":scope > hr")!
    expect(divider.previousElementSibling!.textContent).not.toContain("Didn't start")
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, error: null, failed: undefined } }))
  })

  it("keeps the stage display's NDI switch in More", async () => {
    await openScreens()
    const stageSwitch = () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="screens-ndi-stage"]')
    expect(stageSwitch()).toBeNull()
    const more = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("NDI settings"),
    )!
    await act(async () => more.click())
    await act(async () => stageSwitch()!.click())
    expect(useNdiStore.getState().stage.enabled).toBe(true)
    await act(async () => stageSwitch()!.click())
    expect(useNdiStore.getState().stage.enabled).toBe(false)
  })

  it("lists the displays with their sizes and picks one", async () => {
    useOutputStore.setState({ outputOpen: false })
    await openScreens()
    await act(async () => {
      roomPicker().focus()
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const rows = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
    expect(rows[0]).toContain("Built-in Display")
    expect(rows[0]).toContain("1920\u00d71080")
    expect(rows.at(-1)).toContain("Look for screens again")
    const tv = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.includes("Samsung TV"),
    )!
    await act(async () => tv.click())
    await act(async () => {})
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("reads the displays again from Look for screens again, without changing the choice", async () => {
    useOutputStore.setState({ outputOpen: false, monitorIndex: 1 })
    await openScreens()
    const before = vi.mocked(availableMonitors).mock.calls.length
    await act(async () => {
      roomPicker().focus()
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const again = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.includes("Look for screens again"),
    )!
    await act(async () => again.click())
    await act(async () => {})
    expect(vi.mocked(availableMonitors).mock.calls.length).toBeGreaterThan(before)
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("explains a lone display and offers Look again", async () => {
    monitors.list = [display("Built-in Display", 0)]
    useOutputStore.setState({ monitorIndex: 0, outputOpen: false })
    await openScreens()
    expect(document.body.textContent).toContain("Only this computer")
    expect(roomPicker().textContent).toContain("This computer")
    const look = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Look again",
    )!
    const before = vi.mocked(availableMonitors).mock.calls.length
    await act(async () => look.click())
    expect(vi.mocked(availableMonitors).mock.calls.length).toBeGreaterThan(before)
  })

  it("types a stage message, shows it in the stage view and clears it", async () => {
    useStageStore.setState({ message: "" })
    await openScreens()
    const input = document.getElementById("screens-stage-message") as HTMLInputElement
    expect(document.body.textContent).not.toContain("Clear")
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, "Wrap up in 2 minutes")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(useStageStore.getState().message).toBe("Wrap up in 2 minutes")
    expect(document.body.textContent).toContain("Wrap up in 2 minutes")
    const clear = [...document.querySelectorAll("button")].find((b) => b.textContent === "Clear")!
    await act(async () => clear.click())
    expect(useStageStore.getState().message).toBe("")
  })

  it("moves between screens with the arrow keys, but not inside a text field", async () => {
    await openScreens()
    const selected = () => document.querySelector("[data-selected]")?.getAttribute("data-screen")
    expect(selected()).toBe("0")
    const key = async (el: Element, k: string) =>
      act(
        async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })),
      )
    await key(sw("screens-main"), "ArrowRight")
    expect(selected()).toBe("1")
    expect(document.activeElement).toBe(sw("screens-stage"))
    await key(sw("screens-stage"), "ArrowRight")
    await key(sw("screens-ndi"), "ArrowRight")
    expect(selected()).toBe("2")
    await key(sw("screens-ndi"), "ArrowLeft")
    expect(selected()).toBe("1")
    await key(document.getElementById("screens-stage-message")!, "ArrowRight")
    expect(selected()).toBe("1")
  })

  it("keeps the default theme and transition the old dialog had", async () => {
    await openScreens()
    expect(document.getElementById("screens-scripture-theme")).toBeTruthy()
    expect(document.getElementById("screens-song-theme")).toBeTruthy()
    expect(document.getElementById("screens-transition")?.textContent).toContain("Fade")
  })

  it("opens the theme designer from Themes", async () => {
    const onOpenChange = vi.fn()
    await act(async () => root.render(<BroadcastSettings open onOpenChange={onOpenChange} />))
    const themes = [...document.querySelectorAll("button")].find((b) => b.textContent === "Themes")!
    await act(async () => themes.click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(useBroadcastStore.getState().isDesignerOpen).toBe(true)
    useBroadcastStore.getState().setDesignerOpen(false)
  })
})
