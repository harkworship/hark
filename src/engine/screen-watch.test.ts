import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { monitors, show, success, error } = vi.hoisted(() => ({
  monitors: { list: [] as unknown[] },
  show: vi.fn<(screen: string) => Promise<void>>(() => Promise.resolve()),
  success: vi.fn(),
  error: vi.fn(),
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
vi.mock("./notify", () => ({ notify: { success, error } }))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import { chooseScreen, findDisplay, startScreenWatch, WATCH_MS } from "./screen-watch"

const display = (name: string | null, x: number) => ({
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
  show.mockReset()
  show.mockResolvedValue()
  success.mockClear()
  error.mockClear()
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

  it("shows the screen as lost when its display goes, with what On screen held", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toEqual({
      screen: "live",
      name: "Epson Projector",
      onScreen: "Psalm 23:1",
      open: true,
    })
  })

  it("says what On screen held for a lost stage screen too", async () => {
    useOutputStore.setState({ stageOpen: true })
    await vi.advanceTimersByTimeAsync(0)
    monitors.list = [PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({
      screen: "stage",
      name: "Built-in Display",
      onScreen: "Psalm 23:1",
    })
  })

  it("tells two displays with the same name apart", async () => {
    // Two of the same TV. The room screen is on the second one.
    const tvA = display("LG TV", 1920)
    const tvB = display("LG TV", 3840)
    monitors.list = [LAPTOP, tvA, tvB]
    useOutputStore.setState({ monitorIndex: 2 })
    await openScreen()
    monitors.list = [LAPTOP, tvA]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ screen: "live", name: "LG TV" })

    monitors.list = [LAPTOP, tvA, tvB]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(2)
  })

  it("finds a display with a name of its own after it moves in the layout", () => {
    const watched = { name: "Epson Projector", place: "1920,0 1920x1080", twins: 1 }
    expect(findDisplay([LAPTOP, display("Epson Projector", -1920)], watched)).toBe(1)
    const unnamed = { name: null, place: "1920,0 1920x1080", twins: 0 }
    expect(findDisplay([LAPTOP, display(null, -1920)], unnamed)).toBe(-1)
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
    expect(lost()?.onScreen).toBe("Psalm 23:1")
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
    chooseScreen("live", 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledWith("live")
    expect(lost()).toBeNull()

    monitors.list = [LAPTOP]
    useOutputStore.setState({ outputOpen: false })
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
  })

  it("moves the screen when the display that took the lost one's place is picked", async () => {
    // The projector was index 1. Unplugged, the TV after it becomes index 1,
    // so picking the TV picks the index the screen already has.
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    await openScreen()
    monitors.list = [LAPTOP, TV]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()

    chooseScreen("live", 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledWith("live")
    expect(lost()).toBeNull()
    // Now the TV is watched.
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ name: "Samsung TV" })
  })

  it("keeps the warning and says so when the window can't be moved", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    show.mockRejectedValue(new Error("no such window"))

    chooseScreen("live", 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(error).toHaveBeenCalledWith("Couldn't move the room screen", {
      detail: "Error: no such window",
    })
    expect(lost()).not.toBeNull()

    // The display comes back, but the move fails again: still lost, and no
    // "Screen is back".
    error.mockClear()
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()
    expect(success).not.toHaveBeenCalled()
  })

  it("clears only once the window is back on the display", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    let done = () => {}
    show.mockImplementation(() => new Promise<void>((r) => (done = r)))
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(show).toHaveBeenCalledWith("live")
    expect(lost()).not.toBeNull()
    expect(success).not.toHaveBeenCalled()
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(lost()).toBeNull()
    expect(success).toHaveBeenCalledWith("Screen is back", { detail: "Epson Projector" })
  })

  it("doesn't call a screen closed on purpose lost", async () => {
    await openScreen()
    useOutputStore.setState({ outputOpen: false })
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS * 2)
    expect(lost()).toBeNull()
  })
})
