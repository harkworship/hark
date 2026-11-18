import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { monitors, show, success } = vi.hoisted(() => ({
  monitors: { list: [] as unknown[] },
  show: vi.fn(() => Promise.resolve()),
  success: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () => Promise.resolve(monitors.list),
  primaryMonitor: () => Promise.resolve(monitors.list[0] ?? null),
}))
vi.mock("./outputs", () => ({ outputs: { show } }))
vi.mock("./notify", () => ({ notify: { success } }))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import { startScreenWatch, WATCH_MS } from "./screen-watch"

const display = (name: string, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
  scaleFactor: 1,
})
const LAPTOP = display("Built-in Display", 0)
const PROJECTOR = display("Epson Projector", 1920)

const lost = () => island.get().screenLost

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  island.reset()
  show.mockClear()
  success.mockClear()
  monitors.list = [LAPTOP, PROJECTOR]
  useOutputStore.setState({
    monitorIndex: 1,
    outputOpen: false,
    stageMonitorIndex: 0,
    stageOpen: false,
  })
  useBroadcastStore.setState({
    program: { reference: "Psalm 23:1", segments: [] },
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  stop = startScreenWatch()
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

/** Open the room screen and let the watch note its display. */
async function openScreen() {
  useOutputStore.setState({ outputOpen: true })
  await vi.advanceTimersByTimeAsync(0)
}

describe("screen watch", () => {
  it("doesn't look for displays while no screen is open", async () => {
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3)
    expect(lost()).toBeNull()
  })

  it("shows the screen as lost when its display goes, with what was last sent", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toEqual({
      screen: "live",
      name: "Epson Projector",
      lastSent: "Psalm 23:1",
      open: true,
    })
  })

  it("keeps Hide details while the display is still gone", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    island.toggleScreenLost()
    // What changes on air later wasn't sent to the lost screen.
    useBroadcastStore.setState({ program: { reference: "John 1:1", segments: [] } })
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.open).toBe(false)
    expect(lost()?.lastSent).toBe("Psalm 23:1")
  })

  it("clears when the display comes back and shows the screen there again", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()

    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(success).toHaveBeenCalledWith("Screen is back", { detail: "Epson Projector" })
    expect(show).toHaveBeenCalledWith("live")
  })

  it("follows the display to its new place in the list", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    monitors.list = [PROJECTOR, LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(0)
  })

  it("clears when the operator closes the lost screen or chooses another", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    useOutputStore.setState({ monitorIndex: 0 })
    expect(lost()).toBeNull()
    expect(show).toHaveBeenCalledWith("live")

    monitors.list = [LAPTOP]
    useOutputStore.setState({ outputOpen: false })
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
  })

  it("doesn't call a screen closed on purpose lost", async () => {
    await openScreen()
    useOutputStore.setState({ outputOpen: false })
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS * 2)
    expect(lost()).toBeNull()
  })
})
