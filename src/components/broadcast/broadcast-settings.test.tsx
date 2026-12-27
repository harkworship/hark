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
  currentMonitor: vi.fn(() => Promise.resolve(null)),
}))

import { invoke } from "@tauri-apps/api/core"
import { island } from "@/engine/island"
import { startScreenWatch, WATCH_MS } from "@/engine/screen-watch"
import { useOutputStore } from "@/stores/output-store"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { mainSwitch } from "@/engine/main-switch"
import { useBroadcastStore } from "@/stores"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import { availableMonitors, currentMonitor } from "@tauri-apps/api/window"
import { BroadcastSettings } from "./broadcast-settings"
import { TRIAL_HOLD_MS, TRIAL_REST_MS } from "./use-transition-trial"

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
  await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} tab="main" />))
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

  describe("with Hark's own window on the first of three displays", () => {
    const [DESK, ROOM, STAGE] = [0, 1920, 3840].map((x, i) =>
      display(["Laptop", "TV", "Foldback"][i]!, x),
    )
    beforeEach(() => {
      monitors.list = [DESK!, ROOM!, STAGE!]
      vi.mocked(currentMonitor).mockResolvedValue(DESK as never)
      // Opening the window asks which screens are on.
      vi.mocked(invoke).mockImplementation((command) =>
        Promise.resolve(command === "stage_display_is_open" ? true : null),
      )
      useOutputStore.setState({
        monitorIndex: 1,
        monitor: ROOM,
        stageMonitorIndex: 2,
        stageMonitor: STAGE,
        stageOpen: true,
      })
    })
    afterEach(() => {
      vi.mocked(currentMonitor).mockResolvedValue(null)
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
      useOutputStore.setState({ stageMonitorIndex: 0, stageMonitor: null, stageOpen: false })
    })

    it("says in the list where Hark and the other screen are", async () => {
      await openScreens()
      await act(async () => {
        roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      const rows = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
      expect(rows[0]).toContain("Hark is here")
      expect(rows[1]).toBe("TV1920×1080 · 16:9")
      expect(rows[2]).toContain("Stage screen is here")
    })

    it("says Esc brings Hark back once the screen covers it", async () => {
      await openScreens()
      expect(document.body.textContent).not.toContain("Esc brings Hark back")
      await act(async () => useOutputStore.setState({ monitorIndex: 0, monitor: DESK }))
      expect(document.body.textContent).toContain(
        "Hark is on this display too. While the main screen is on, it covers Hark. Esc brings Hark back.",
      )
    })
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

  it("reads the list again when the chosen display changes in the same place", async () => {
    const projector = display("Epson Projector", 1920)
    monitors.list = [display("Built-in Display", 0), projector]
    useOutputStore.setState({ monitorIndex: 1, monitor: projector })
    await openScreens()
    expect(roomPicker().textContent).toContain("1920×1080")

    const smaller = { ...projector, size: { width: 1280, height: 720 } }
    monitors.list = [display("Built-in Display", 0), smaller]
    await act(async () => useOutputStore.setState({ monitor: smaller }))
    await act(async () => {})
    expect(roomPicker().textContent).toContain("1280×720")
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
    expect(notices.parentElement).toBe(content)
    expect(notices.className).toMatch(/(^|\s)shrink-0(\s|$)/)
  })
})

describe("the Set up screens window", () => {
  const paneSwitch = () =>
    document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="screens-pane-title"]')!
  const tabEl = (name: string) => document.getElementById(`screens-tab-${name}`)!
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === label,
    )!
  const key = async (el: Element, k: string) =>
    act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })))

  // The window reads the real state of Main when it opens.
  beforeEach(() => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "live_output_is_open" ? useOutputStore.getState().outputOpen : null),
    )
  })
  afterEach(() => {
    mainSwitch.keepOn()
    vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
  })

  it("has a title, a rail of three tabs and a panel for the chosen one", async () => {
    await openScreens()
    expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Set up screens")
    const list = document.querySelector('[role="tablist"]')!
    expect(list.getAttribute("aria-orientation")).toBe("vertical")
    expect([...list.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      expect.stringContaining("Main screen"),
      expect.stringContaining("Stage screen"),
      expect.stringContaining("NDI stream"),
    ])
    expect(tabEl("main").getAttribute("aria-selected")).toBe("true")
    expect(document.getElementById("screens-pane-title")?.textContent).toBe("Main screen")
    expect(document.querySelector('[role="tabpanel"]')).toBeTruthy()
    expect(document.querySelector('[aria-label="Display for Main screen"]')).toBeTruthy()
  })

  it("opens on the screen it was asked for", async () => {
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} tab="ndi" />))
    expect(tabEl("ndi").getAttribute("aria-selected")).toBe("true")
    expect(document.getElementById("screens-pane-title")?.textContent).toBe("NDI stream")
    // The arrows its foot names work at once.
    expect(document.activeElement).toBe(tabEl("ndi"))
    await key(tabEl("ndi"), "ArrowUp")
    expect(tabEl("stage").getAttribute("aria-selected")).toBe("true")
  })

  it("changes the panel with the arrow keys, Home and End", async () => {
    await openScreens()
    await key(tabEl("main"), "ArrowDown")
    expect(tabEl("stage").getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabEl("stage"))
    expect(document.getElementById("screens-pane-title")?.textContent).toBe("Stage screen")
    await key(tabEl("stage"), "End")
    expect(tabEl("ndi").getAttribute("aria-selected")).toBe("true")
    await key(tabEl("ndi"), "ArrowUp")
    expect(tabEl("stage").getAttribute("aria-selected")).toBe("true")
    await key(tabEl("stage"), "Home")
    expect(tabEl("main").getAttribute("aria-selected")).toBe("true")
  })

  it("shows the switch as the open state and toggles the stage screen through outputs", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "live_output_is_open" ? true : null),
    )
    useOutputStore.setState({ outputOpen: true, stageOpen: false })
    await openScreens()
    expect(paneSwitch().getAttribute("data-state")).toBe("checked")
    await act(async () => tabEl("stage").click())
    expect(paneSwitch().getAttribute("data-state")).toBe("unchecked")
    vi.mocked(invoke).mockClear()
    await act(async () => paneSwitch().click())
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "show_stage_display")).toBe(true)
  })

  it("asks before turning Main off, and Esc keeps it on without closing the window", async () => {
    const onOpenChange = vi.fn()
    useOutputStore.setState({ outputOpen: true })
    await act(async () => root.render(<BroadcastSettings open onOpenChange={onOpenChange} />))
    vi.mocked(invoke).mockClear()
    await act(async () => paneSwitch().click())
    expect(document.body.textContent).toContain("Turn off the main screen?")
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(false)
    expect(button("Blank instead")).toBeUndefined()
    expect(document.activeElement).toBe(button("Keep it on"))

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it("doesn't ask again when it opens after being closed with the question up", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openScreens()
    await act(async () => paneSwitch().click())
    expect(document.body.textContent).toContain("Turn off the main screen?")
    await act(async () => root.render(<div />))
    await openScreens()
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
  })

  it("drops the question when Main goes off another way", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openScreens()
    await act(async () => paneSwitch().click())
    await act(async () => useOutputStore.setState({ outputOpen: false }))
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
    expect(mainSwitch.isAsking()).toBe(false)
  })

  it("turns Main off from Turn off", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openScreens()
    await act(async () => paneSwitch().click())
    vi.mocked(invoke).mockClear()
    await act(async () => button("Turn off").click())
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(true)
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
  })

  it("offers Blank instead only while something is on air, and blanks", async () => {
    useOutputStore.setState({ outputOpen: true })
    const toggleBlack = vi.fn()
    useBroadcastStore.setState({
      programSlide: { elements: [], background: {} } as never,
      toggleBlack,
    })
    try {
      await openScreens()
      await act(async () => paneSwitch().click())
      vi.mocked(invoke).mockClear()
      await act(async () => button("Blank instead").click())
      expect(toggleBlack).toHaveBeenCalledTimes(1)
      expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(false)
    } finally {
      useBroadcastStore.setState({ programSlide: null })
    }
  })

  it("turns Main on without asking", async () => {
    useOutputStore.setState({ outputOpen: false })
    await openScreens()
    vi.mocked(invoke).mockClear()
    await act(async () => paneSwitch().click())
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === "hide_live_output")).toBe(false)
  })

  it("moves to the screen asked for while it is open, even after a pick on the rail", async () => {
    function Bound() {
      const tab = useUiStore((s) => s.screens)
      return tab ? <BroadcastSettings open onOpenChange={() => {}} tab={tab} /> : null
    }
    try {
      await act(async () => useUiStore.getState().openScreens("ndi"))
      await act(async () => root.render(<Bound />))
      await act(async () => {})
      expect(tabEl("ndi").getAttribute("aria-selected")).toBe("true")
      await act(async () => tabEl("stage").click())
      expect(tabEl("stage").getAttribute("aria-selected")).toBe("true")
      await act(async () => useUiStore.getState().openScreens("ndi"))
      expect(tabEl("ndi").getAttribute("aria-selected")).toBe("true")
    } finally {
      useUiStore.getState().closeScreens()
    }
  })

  it("leaves Main alone on Space in the rail, since a held key repeats", async () => {
    useOutputStore.setState({ outputOpen: true })
    await openScreens()
    await key(tabEl("main"), " ")
    expect(document.body.textContent).not.toContain("Turn off the main screen?")
  })

  it("starts and stops the NDI stream from its switch", async () => {
    await openScreens()
    await act(async () => tabEl("ndi").click())
    expect(paneSwitch().getAttribute("data-state")).toBe("unchecked")
    await act(async () => paneSwitch().click())
    expect(useNdiStore.getState().audience.enabled).toBe(true)
    await act(async () => paneSwitch().click())
    expect(useNdiStore.getState().audience.enabled).toBe(false)
  })

  it("shows the stream empty while a slide is on air, since NDI sends only verses and lyrics", async () => {
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, on: true } }))
    useBroadcastStore.getState().setProgram({ reference: "John 11:35", segments: [] })
    try {
      await act(async () =>
        root.render(<BroadcastSettings open onOpenChange={() => {}} tab="ndi" />),
      )
      const sent = () => document.querySelector('[role="tabpanel"] canvas')
      expect(sent()).toBeTruthy()

      // A slide goes on air with its deck's name where a verse has its reference.
      const deck = { reference: "Notices", segments: [] }
      const slide = { id: "s1", elements: [], background: {} } as never
      await act(async () => useBroadcastStore.getState().setProgram(deck, null, slide))
      expect(sent()).toBeNull()
    } finally {
      useBroadcastStore.getState().clearProgram()
      useNdiFeeds.setState((s) => ({ audience: { ...s.audience, on: false } }))
    }
  })

  it("shows a missing NDI library in words, with the paths kept in the title", async () => {
    const paths =
      "unable to locate NDI library at sdk/ndi/linux/libndi.so, sdk/ndi/linux/libndi.so.6"
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, error: paths, failed: "start" } }))
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} tab="ndi" />))
    await act(async () => {})
    const panel = document.querySelector<HTMLElement>('[role="tabpanel"]')!
    expect(panel.textContent).toContain("Didn't start: Hark couldn't find NDI on this computer.")
    expect(panel.textContent).not.toContain("sdk/ndi")
    expect(panel.querySelector(`[title="${paths}"]`)).toBeTruthy()
    useNdiFeeds.setState((s) => ({ audience: { ...s.audience, error: null, failed: undefined } }))
  })

  it("keeps the stage display's NDI switch in its own popover", async () => {
    await act(async () => root.render(<BroadcastSettings open onOpenChange={() => {}} tab="ndi" />))
    const stageSwitch = () =>
      document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="screens-ndi-stage"]')
    expect(stageSwitch()).toBeNull()
    await act(async () => button("Stage display feed").click())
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

  it("numbers displays of one name, so two projectors alike can be told apart", async () => {
    const EPSONS = [display("Epson Projector", 1920), display("Epson Projector", 3840)]
    monitors.list = [display("Built-in Display", 0), ...EPSONS]
    useOutputStore.setState({ outputOpen: false, monitorIndex: 2, monitor: EPSONS[1] })
    await openScreens()
    expect(roomPicker().textContent).toContain("Epson Projector 2 · ")
    await act(async () => {
      roomPicker().focus()
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const names = [...document.querySelectorAll('[role="option"] [title]')].map(
      (o) => o.textContent,
    )
    expect(names).toEqual(["Built-in Display", "Epson Projector 1", "Epson Projector 2"])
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

  it("says it is looking, with no warning, until the displays are first read", async () => {
    const monitor = display("Samsung TV", 3840)
    useOutputStore.setState({ outputOpen: false, monitorIndex: 1, monitor })
    let answer!: (list: never) => void
    vi.mocked(availableMonitors).mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    )
    await openScreens()
    expect(roomPicker().textContent).toBe("Looking for screens")
    expect(roomPicker().className).not.toContain("text-warning")

    await act(async () => answer([] as never))
    expect(roomPicker().textContent).toBe("No monitors detected")
    expect(roomPicker().className).toContain("text-warning")
    vi.mocked(availableMonitors).mockImplementation(() => Promise.resolve(monitors.list as never))
  })

  it("says it couldn't read the displays, not that there are none, and reads them when asked", async () => {
    useOutputStore.setState({ outputOpen: false, monitorIndex: 1 })
    vi.mocked(availableMonitors).mockRejectedValue("no window system")
    await openScreens()
    expect(roomPicker().textContent).toBe("Couldn't read the displays")

    vi.mocked(availableMonitors).mockImplementation(() => Promise.resolve(monitors.list as never))
    await act(async () => {
      roomPicker().focus()
      roomPicker().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const again = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.includes("Look for screens again"),
    )!
    await act(async () => again.click())
    await act(async () => {})
    expect(roomPicker().textContent).toContain("Samsung TV")
  })

  it("explains a lone display and offers Look again", async () => {
    monitors.list = [display("Built-in Display", 0)]
    useOutputStore.setState({ monitorIndex: 0, outputOpen: false })
    await openScreens()
    expect(document.body.textContent).toContain("Only this computer")
    expect(roomPicker().textContent).toContain("This computer")
    const before = vi.mocked(availableMonitors).mock.calls.length
    await act(async () => button("Look again").click())
    expect(vi.mocked(availableMonitors).mock.calls.length).toBeGreaterThan(before)
  })

  it("says a lost display is not found and where to pick another", async () => {
    island.setScreenLost([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why: "missing" },
    ])
    await openScreens()
    expect(document.body.textContent).toContain("Not found. Plug it back in")
  })

  it.each([
    ["unconfirmed", "It's connected, but Hark couldn't confirm the projector is showing on it."],
    ["unsure", "One of two displays with this name went"],
  ] as const)("never calls a connected display unplugged (%s)", async (why, note) => {
    island.setScreenLost([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: false, why },
    ])
    await openScreens()
    const text = document.body.textContent
    expect(roomPicker().textContent).toContain("Epson Projector not confirmed")
    expect(text).toContain(note)
    expect(text).toContain("Check Epson Projector")
    expect(text).not.toContain("Plug it back in")
    expect(text).not.toContain("Waiting for Epson Projector")
  })

  it("keeps the default themes and the transition", async () => {
    await openScreens()
    expect(document.getElementById("screens-scripture-theme")).toBeTruthy()
    expect(document.getElementById("screens-song-theme")).toBeTruthy()
    expect(document.getElementById("screens-transition")?.textContent).toContain("Fade")
  })

  it("offers how long and how smooth a transition is, but not for None", async () => {
    const before = useSettingsStore.getState().defaultTransition
    try {
      await openScreens()
      await act(async () => button("More transition settings").click())
      const more = document.querySelector('[data-slot="popover-content"]')!
      // Its controls load the first time More opens.
      await act(async () => void (await import("./transition-fields")))
      expect(more.textContent).toContain("Duration")
      expect(more.textContent).toContain("Easing")
      await act(async () =>
        useSettingsStore.getState().setDefaultTransition({ ...before, type: "none" }),
      )
      expect(more.textContent).not.toContain("Duration")
      expect(more.textContent).not.toContain("Easing")
      expect(button("More transition settings").disabled).toBe(true)
    } finally {
      useSettingsStore.setState({ defaultTransition: before })
    }
  })

  describe("trying a transition", () => {
    const picture = () =>
      document.querySelector<HTMLElement>('#screens-panel [data-slot="monitor"]')!
    const openList = () =>
      act(async () => {
        document
          .getElementById("screens-transition")!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
    const row = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent === name,
      )!
    const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
    const before = useSettingsStore.getState().defaultTransition

    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
    afterEach(() => {
      vi.useRealTimers()
      useSettingsStore.setState({ defaultTransition: before })
      useBroadcastStore.setState({ programCountdown: null })
    })

    it("plays the lit one in Main's picture, saves only a pick, then goes back", async () => {
      useOutputStore.setState({ outputOpen: false })
      await openScreens()
      expect(picture().textContent).toBe("Off")
      await openList()
      await act(async () => row("Cover").focus())
      expect(picture().textContent).toContain("Sample")
      expect(picture().textContent).toContain("Slide A")
      await wait(TRIAL_REST_MS)
      expect(picture().textContent).toContain("Slide B")
      expect(useSettingsStore.getState().defaultTransition).toEqual(before)

      await act(async () => {
        row("Cover").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      expect(useSettingsStore.getState().defaultTransition.type).toBe("cover")
      await wait(TRIAL_REST_MS + before.durationMs + TRIAL_HOLD_MS)
      expect(picture().textContent).toBe("Off")
    })

    it("drops the red and On air while a sample shows, and leaves the room alone", async () => {
      useBroadcastStore.setState({ programCountdown: { endsAt: Date.now() + 60_000 } as never })
      const program = useBroadcastStore.getState().programCountdown
      await openScreens()
      expect(picture().dataset.live).toBe("true")
      vi.mocked(invoke).mockClear()
      await openList()
      await act(async () => row("Zoom").focus())
      await wait(TRIAL_REST_MS)
      expect(picture().dataset.live).toBeUndefined()
      expect(picture().textContent).not.toContain("On air")
      expect(useBroadcastStore.getState().programCountdown).toBe(program)
      expect(invoke).not.toHaveBeenCalled()
    })

    it("goes back after a letter typed on the closed list picks one", async () => {
      useOutputStore.setState({ outputOpen: false })
      await openScreens()
      await act(async () => {
        document
          .getElementById("screens-transition")!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }))
      })
      expect(useSettingsStore.getState().defaultTransition.type).toBe("zoom")
      expect(picture().textContent).toContain("Sample")
      await wait(TRIAL_REST_MS + before.durationMs + TRIAL_HOLD_MS)
      expect(picture().textContent).toBe("Off")
    })

    it("plays a change made in More", async () => {
      useSettingsStore.setState({ defaultTransition: { ...before, type: "crossfade" } })
      await openScreens()
      await act(async () => button("More transition settings").click())
      await wait(TRIAL_REST_MS)
      expect(picture().textContent).toContain("Slide B")
      expect(document.querySelector('[data-slot="popover-content"]')!.textContent).not.toContain(
        "Slide",
      )
    })
  })

  it("counts down while the numbers show, then offers Identify screens again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      useBroadcastStore.setState({ program: null, programSlide: null })
      await openScreens()
      await act(async () => button("Identify screens").click())
      expect(button("Showing numbers · 5s")).toBeDefined()
      act(() => vi.advanceTimersByTime(4000))
      expect(button("Showing numbers · 1s")).toBeDefined()
      act(() => vi.advanceTimersByTime(1000))
      expect(button("Identify screens")).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("explains the stage and NDI looks instead of offering themes", async () => {
    await openScreens()
    await act(async () => tabEl("stage").click())
    expect(document.getElementById("screens-scripture-theme")).toBeNull()
    expect(document.body.textContent).toContain("The stage has one layout made for reading")
    await act(async () => tabEl("ndi").click())
    expect(document.body.textContent).toContain("NDI uses the main screen's looks")
  })

  it("opens the theme designer from Open Themes", async () => {
    const onOpenChange = vi.fn()
    await act(async () => root.render(<BroadcastSettings open onOpenChange={onOpenChange} />))
    await act(async () => button("Open Themes").click())
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(useBroadcastStore.getState().isDesignerOpen).toBe(true)
    useBroadcastStore.getState().setDesignerOpen(false)
  })
})
