import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { monitors, windows, held, show, follow, success, error } = vi.hoisted(() => ({
  monitors: { list: [] as unknown[], fails: false },
  /** The display each screen's window says it is on. The system may never say. */
  windows: { "live-output": null, "stage-display": null } as Record<string, unknown>,
  /** The frame the backend holds: Program, as last sent, unless a test says. */
  held: { keys: JSON.stringify(["__black__", null]), kept: false },
  show: vi.fn<(screen: string, display?: unknown) => Promise<unknown>>(),
  follow: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((command: string, args?: { label: string }) =>
    Promise.resolve(
      command === "plugin:window|current_monitor" ? windows[args?.label ?? ""] : null,
    ),
  ),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () =>
    monitors.fails ? Promise.reject(new Error("no list")) : Promise.resolve(monitors.list),
  primaryMonitor: () => Promise.resolve(monitors.list[0] ?? null),
  currentMonitor: () => Promise.resolve(null),
}))
vi.mock("./outputs", () => ({
  outputs: { show, follow },
  heldFrame: () => held,
  frameKeys: (b?: string, f?: string | null) => JSON.stringify([b ?? "__black__", f ?? null]),
}))
vi.mock("./notify", () => ({ notify: { success, error } }))

import { isOwnName, type Display } from "@/lib/screens"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import {
  chooseScreen,
  displayKey,
  findDisplay,
  matchDisplay,
  pickScreen,
  retryScreen,
  startScreenWatch,
  WATCH_MS,
} from "./screen-watch"
import { AWAY_MS, PUT_BACK_MS } from "./screen-watch/away"

const display = (name: string | null, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
  scaleFactor: 1,
})
const LAPTOP = display("Built-in Display", 0)
const PROJECTOR = display("Epson Projector", 1920)

/** The first lost screen, with whether the card is open. */
const lost = () => {
  const s = island.get().screenLost
  return s ? { ...s.screens[0], open: s.open } : null
}
const lostScreens = () => island.get().screenLost?.screens.map((l) => l.screen) ?? []

/**
 * What the backend answers for a show: the window goes to the display asked
 * for, found where it is in the list now, or else to the display its index
 * points at, or the first one when that index is gone, and is read back
 * there. A display asked for that isn't connected is refused.
 */
function placed(screen: string, want?: unknown) {
  const list = monitors.list as Display[]
  const s = useOutputStore.getState()
  let index = screen === "live" ? s.monitorIndex : s.stageMonitorIndex
  if (want) {
    index = list.findIndex((m) => displayKey(m) === displayKey(want as Display))
    if (index === -1) return Promise.reject(new Error("That display isn't connected now."))
  }
  const display = list[index] ?? list[0] ?? null
  const at = display ? list.indexOf(display) : -1
  return Promise.resolve({
    chosen: index in list,
    display,
    index: at === -1 ? null : at,
    on: display,
  })
}

let stop: () => void

beforeEach(() => {
  held.keys = JSON.stringify(["__black__", null])
  held.kept = false
  vi.useFakeTimers()
  island.reset()
  show.mockReset()
  show.mockImplementation(placed)
  success.mockClear()
  error.mockClear()
  monitors.list = [LAPTOP, PROJECTOR]
  monitors.fails = false
  windows["live-output"] = windows["stage-display"] = null
  useOutputStore.setState(
    { ...useOutputStore.getInitialState(), monitorIndex: 1, stageMonitorIndex: 0 },
    true,
  )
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

describe("a window that left its display while the display is still there", () => {
  beforeEach(async () => {
    windows["live-output"] = PROJECTOR
    // A show puts it on the display asked for, as the desktop would.
    show.mockImplementation((screen, want) => {
      windows["live-output"] = want
      return placed(screen, want)
    })
    await openScreen()
    await vi.advanceTimersByTimeAsync(WATCH_MS)
  })

  /** As when a projector drops out and is back before the next look. */
  const wander = async () => {
    windows["live-output"] = LAPTOP
    await vi.advanceTimersByTimeAsync(WATCH_MS + AWAY_MS)
  }

  it("goes back to it, and says so", async () => {
    await wander()
    expect(show).toHaveBeenCalledExactlyOnceWith("live", PROJECTOR, true)
    expect(windows["live-output"]).toEqual(PROJECTOR)
    expect(success).toHaveBeenCalledWith("Screen is back", { detail: "Epson Projector" })
    expect(lost()).toBeNull()
  })

  it("stays put when it was only passing", async () => {
    windows["live-output"] = LAPTOP
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    windows["live-output"] = PROJECTOR
    await vi.advanceTimersByTimeAsync(AWAY_MS + WATCH_MS * 2)
    expect(show).not.toHaveBeenCalled()
    expect(lost()).toBeNull()
  })

  it("isn't fought over when something keeps moving it: the card asks", async () => {
    await wander()
    await wander()
    expect(show).toHaveBeenCalledTimes(1)
    expect(lost()).toMatchObject({ screen: "live", why: "unconfirmed" })

    retryScreen("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledTimes(2)
    expect(lost()).toBeNull()
  })

  it("goes back again when the last time was long ago", async () => {
    await wander()
    await vi.advanceTimersByTimeAsync(PUT_BACK_MS)
    await wander()
    expect(show).toHaveBeenCalledTimes(2)
    expect(lost()).toBeNull()
  })

  it("is said when it can't be put back", async () => {
    show.mockRejectedValue(new Error("Couldn't move the window"))
    await wander()
    expect(lost()).toMatchObject({ screen: "live", why: "unconfirmed" })
  })

  it("is where it belongs on a display that mirrors its own", async () => {
    windows["live-output"] = { ...PROJECTOR, name: "Recorder" }
    await vi.advanceTimersByTimeAsync((WATCH_MS + AWAY_MS) * 2)
    expect(show).not.toHaveBeenCalled()
    expect(lost()).toBeNull()
  })
})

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
      kept: false,
      why: "missing",
      open: true,
    })
  })

  it("logs a display list it can't get once, and looks again until it can", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    await openScreen()
    monitors.fails = true
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3)
    expect(logged).toHaveBeenCalledTimes(1)

    monitors.fails = false
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ screen: "live" })
    monitors.fails = true
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(logged).toHaveBeenCalledTimes(2)
    logged.mockRestore()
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

  it("names the room's kept frame on both cards when it arrives after the loss", async () => {
    // After a reload, Program here is empty and the backend's frame isn't in yet.
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useBroadcastStore.setState({ program: null })
    held.kept = true
    useOutputStore.setState({
      stageMonitorIndex: 2,
      retainedOnAir: false,
      retainedTitle: null,
    })
    useOutputStore.setState({ outputOpen: true, stageOpen: true })
    await vi.advanceTimersByTimeAsync(0)
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(island.get().screenLost?.screens.map((l) => l.onScreen)).toEqual([null, null])

    useOutputStore.setState({ retainedOnAir: true, retainedTitle: "John 3:16" })
    expect(island.get().screenLost?.screens.map((l) => [l.screen, l.onScreen, l.kept])).toEqual([
      ["live", "John 3:16", true],
      ["stage", "John 3:16", true],
    ])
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

  it("warns when one of two look-alike displays goes and the other takes its place", async () => {
    // Two of the same TV. The room screen is on the second. Unplugged, the
    // first TV is moved into the second one's place by the system.
    const tvA = display("LG TV", 1920)
    const tvB = display("LG TV", 3840)
    monitors.list = [LAPTOP, tvA, tvB]
    useOutputStore.setState({ monitorIndex: 2 })
    await openScreen()
    monitors.list = [LAPTOP, display("LG TV", 3840)]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    // The card can't say this one is missing: one at its place is still there.
    expect(lost()).toMatchObject({ screen: "live", name: "LG TV", why: "unsure" })
    expect(show).not.toHaveBeenCalled()
  })

  it("notices the loss when a twin connected later is left behind", async () => {
    // One Epson at the pick. A second one of the same model is connected,
    // then the first is unplugged.
    const twin = display("Epson Projector", 3840)
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await openScreen()
    monitors.list = [LAPTOP, PROJECTOR, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    monitors.list = [LAPTOP, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    expect(lost()).toMatchObject({ screen: "live", name: "Epson Projector", why: "missing" })
    expect(show).not.toHaveBeenCalled()
    // The choice is still the projector that went, not the twin.
    expect(useOutputStore.getState().monitor).toMatchObject({ position: { x: 1920, y: 0 } })
  })

  it("stops trusting the saved name once a twin is seen", async () => {
    const twin = display("Epson Projector", 3840)
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await openScreen()
    monitors.list = [LAPTOP, PROJECTOR, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    const saved = useOutputStore.getState().monitor!
    expect(saved).toMatchObject({ position: { x: 1920, y: 0 }, nameUnique: false })
    // So a later Show refuses the twin left behind rather than use it.
    expect(matchDisplay([LAPTOP, twin], saved)).toBe(-1)
  })

  it("stops trusting the saved name at once when a twin is there as the screen opens", async () => {
    // One Epson at the pick, and a second one connected since.
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    monitors.list = [LAPTOP, PROJECTOR, display("Epson Projector", 3840)]
    await openScreen()
    expect(useOutputStore.getState().monitor).toMatchObject({ nameUnique: false })
  })

  it("finds a display with a name of its own after it moves in the layout", () => {
    const watched = { name: "Epson Projector", place: "1920,0 1920x1080", twins: 1, lookalikes: 1 }
    expect(findDisplay([LAPTOP, display("Epson Projector", -1920)], watched)).toBe(1)
    const unnamed = { name: null, place: "1920,0 1920x1080", twins: 0, lookalikes: 1 }
    expect(findDisplay([LAPTOP, display(null, -1920)], unnamed)).toBe(-1)
    // A projector keeps its mode when it moves ports, so another size is not it.
    const smaller = { ...display("Epson Projector", -1920), size: { width: 1280, height: 720 } }
    expect(findDisplay([LAPTOP, smaller], watched)).toBe(-1)
  })

  it("warns when a Windows display slot is taken by another monitor", async () => {
    // Windows names displays by output. The projector on DISPLAY2 is
    // unplugged and another monitor comes up on DISPLAY2 elsewhere.
    const slot1 = display("\\\\.\\DISPLAY1", 0)
    monitors.list = [slot1, display("\\\\.\\DISPLAY2", 1920)]
    await openScreen()
    monitors.list = [slot1, display("\\\\.\\DISPLAY2", 3840)]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ screen: "live", why: "missing" })
    expect(show).not.toHaveBeenCalled()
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
    expect(show).toHaveBeenCalledWith("live", PROJECTOR, true)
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

  it("moves an open screen when another display is set for it elsewhere, and only an open one", async () => {
    useOutputStore.setState({ monitorIndex: 0 })
    useOutputStore.setState({ stageMonitorIndex: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(show).not.toHaveBeenCalled()

    useOutputStore.setState({ stageOpen: true })
    await openScreen()
    useOutputStore.setState({ monitorIndex: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(show.mock.calls.map(([screen]) => screen)).toEqual(["live"])
    useOutputStore.setState({ stageMonitorIndex: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(show.mock.calls.map(([screen]) => screen)).toEqual(["live", "stage"])
  })

  it("clears when the operator closes the lost screen or chooses another", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    void chooseScreen("live", 0, LAPTOP)
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledWith("live", LAPTOP, true)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(0)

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

    void chooseScreen("live", 1, TV)
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledWith("live", TV, true)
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

    expect(await chooseScreen("live", 0, LAPTOP)).toBe(false)
    expect(error).toHaveBeenCalledWith("Couldn't move the room screen", {
      detail: "Error: no such window",
    })
    expect(lost()).toMatchObject({ why: "missing" })
    // The failed pick isn't kept.
    expect(useOutputStore.getState().monitorIndex).toBe(1)

    // The display comes back, but the move fails again: the card says the
    // window couldn't be confirmed there, with no second notice and no
    // "Screen is back".
    error.mockClear()
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ why: "unconfirmed" })
    expect(error).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
  })

  it("tries the move again from the card and clears once it lands", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    show.mockRejectedValue(new Error("no such window"))
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ why: "unconfirmed" })
    // It waits for the operator rather than trying every few seconds.
    show.mockClear()
    await vi.advanceTimersByTimeAsync(WATCH_MS * 2)
    expect(show).not.toHaveBeenCalled()

    show.mockImplementation(placed)
    retryScreen("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(show).toHaveBeenCalledWith("live", PROJECTOR, true)
    expect(lost()).toBeNull()
    expect(success).toHaveBeenCalledWith("Screen is back", { detail: "Epson Projector" })
  })

  it("clears only once the window is back on the display", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    let done = () => {}
    show.mockImplementation(
      (screen, want) => new Promise((r) => (done = () => r(placed(screen, want)))),
    )
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(show).toHaveBeenCalledWith("live", PROJECTOR, true)
    expect(lost()).not.toBeNull()
    expect(success).not.toHaveBeenCalled()
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(lost()).toBeNull()
    expect(success).toHaveBeenCalledWith("Screen is back", { detail: "Epson Projector" })
  })

  it("keeps the warning when the window isn't read back on the display", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    // The system ignored the move: the window still reports the laptop.
    show.mockResolvedValue({ chosen: true, display: PROJECTOR, index: 1, on: LAPTOP })
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(show).toHaveBeenCalledWith("live", PROJECTOR, true)
    expect(lost()).toMatchObject({ why: "unconfirmed" })
    expect(success).not.toHaveBeenCalled()
  })

  it("identifies the actual display after a refused move between hardware IDs", async () => {
    const here = display("0x1394", 0)
    const square = { ...display("0x1394", 1920), size: { width: 1080, height: 1080 } }
    monitors.list = [here, square]
    useOutputStore.setState({ monitorIndex: 0, monitor: here })
    await openScreen()
    show.mockResolvedValue({ chosen: true, display: square, index: 1, on: here })
    expect(await pickScreen("live", displayKey(square))).toBe(false)
    expect(error).toHaveBeenCalledWith("Couldn't move the room screen", {
      detail: expect.stringContaining("1920×1080"),
    })
    expect(useOutputStore.getState().monitorIndex).toBe(0)
  })

  it("names a lost hardware-ID display as Display N instead of its hex code", async () => {
    const hex = { ...display("0x1394", 1920), size: { width: 1080, height: 1080 } }
    monitors.list = [display("Built-in Display", 0), hex]
    useOutputStore.setState({ monitorIndex: 1, monitor: hex })
    await openScreen()
    monitors.list = [display("Built-in Display", 0)]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toMatchObject({ name: "Display 2", why: "missing" })
  })

  it("says so when a picked move is read back on another display", async () => {
    await openScreen()
    show.mockResolvedValue({ chosen: true, display: LAPTOP, index: 0, on: PROJECTOR })
    expect(await chooseScreen("live", 0, LAPTOP)).toBe(false)
    expect(error).toHaveBeenCalledWith("Couldn't move the room screen", {
      detail: expect.stringContaining("The window is still on Epson Projector (1920×1080)"),
    })
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("keeps the warning when the backend used another display than the chosen one", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    show.mockResolvedValue({ chosen: false, display: LAPTOP, index: 0, on: LAPTOP })
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()
    expect(success).not.toHaveBeenCalled()
  })

  it("keeps the warning when the window can't be read back", async () => {
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    show.mockResolvedValue({ chosen: true, display: PROJECTOR, index: 1, on: null })
    monitors.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()
    expect(success).not.toHaveBeenCalled()
  })

  it("doesn't call a screen closed on purpose lost", async () => {
    await openScreen()
    useOutputStore.setState({ outputOpen: false })
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS * 2)
    expect(lost()).toBeNull()
  })

  it("keeps the index on the display when another one before it goes", async () => {
    // The room screen's projector is index 1 and the stage TV index 2. The
    // projector goes while only the stage is open, so the TV is index 1 now.
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ stageMonitorIndex: 2 })
    useOutputStore.setState({ stageOpen: true })
    await vi.advanceTimersByTimeAsync(0)
    monitors.list = [LAPTOP, TV]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().stageMonitorIndex).toBe(1)
    // Following the list isn't a move.
    expect(show).not.toHaveBeenCalled()
  })

  it("shows both screens lost and lets either come back first", async () => {
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ stageMonitorIndex: 2 })
    useOutputStore.setState({ stageOpen: true })
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lostScreens()).toEqual(["live", "stage"])
    expect(island.get().screenLost?.screens[1]).toMatchObject({ name: "Samsung TV" })

    // The stage TV comes back first.
    monitors.list = [LAPTOP, TV]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lostScreens()).toEqual(["live"])
    expect(useOutputStore.getState().stageMonitorIndex).toBe(1)
    expect(show).toHaveBeenCalledWith("stage", TV, true)

    // Then the projector, ahead of the TV in the list again.
    monitors.list = [LAPTOP, PROJECTOR, TV]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lostScreens()).toEqual([])
    expect(useOutputStore.getState().monitorIndex).toBe(1)
    expect(useOutputStore.getState().stageMonitorIndex).toBe(2)
  })

  it("lets the operator move the room screen while the stage is still lost", async () => {
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ stageMonitorIndex: 2 })
    useOutputStore.setState({ stageOpen: true })
    await openScreen()
    monitors.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(await chooseScreen("live", 0, LAPTOP)).toBe(true)
    expect(lostScreens()).toEqual(["stage"])
  })

  it("moves to the newest pick when picks overlap", async () => {
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    await openScreen()
    let land = () => {}
    show.mockImplementationOnce(
      (screen, want) => new Promise((r) => (land = () => r(placed(screen, want)))),
    )
    const first = chooseScreen("live", 0, LAPTOP)
    await vi.advanceTimersByTimeAsync(0)
    // Two more picks while the first is still moving.
    const second = chooseScreen("live", 1, PROJECTOR)
    const third = chooseScreen("live", 2, TV)
    await vi.advanceTimersByTimeAsync(0)
    // One move at a time.
    expect(show).toHaveBeenCalledTimes(1)
    land()
    expect(await first).toBe(true)
    // The middle pick was replaced before it ran.
    expect(await second).toBe(false)
    expect(await third).toBe(true)
    expect(show.mock.calls.map((c) => c[1])).toEqual([LAPTOP, TV])
    expect(useOutputStore.getState().monitorIndex).toBe(2)
  })
})

describe("matching a saved pick", () => {
  const OTHER_EPSON = display("Epson Projector", 3840)

  it("refuses the twin left after the picked one is unplugged", () => {
    // Two Epsons were connected at the pick, so its name wasn't its own.
    expect(matchDisplay([LAPTOP, OTHER_EPSON], { ...PROJECTOR, nameUnique: false })).toBe(-1)
  })

  it("never finds a moved display by an X11 output name", () => {
    // On X11 the name is the output's, such as HDMI-1, not the display's.
    for (const name of ["HDMI-1", "HDMI-A-0", "DP-1-1", "eDP1", "DisplayPort-0", "screen"]) {
      expect(isOwnName(name)).toBe(false)
    }
    for (const name of ["Epson Projector", "DELL U2415", "HDMI", "TV One"]) {
      expect(isOwnName(name)).toBe(true)
    }
    const picked = { ...display("HDMI-1", 1920), nameUnique: true }
    expect(matchDisplay([display("eDP-1", 0), display("HDMI-1", 3840)], picked)).toBe(-1)
  })

  it("never finds a moved display by a Windows slot name", () => {
    const picked = { ...display("\\\\.\\DISPLAY2", 1920), nameUnique: true }
    const list = [display("\\\\.\\DISPLAY1", 0), display("\\\\.\\DISPLAY2", 3840)]
    expect(matchDisplay(list, picked)).toBe(-1)
  })

  it("finds a projector with a name of its own on another port, in the same mode", () => {
    const picked = { ...PROJECTOR, nameUnique: true }
    expect(matchDisplay([LAPTOP, OTHER_EPSON], picked)).toBe(1)
    const smaller = { ...OTHER_EPSON, size: { width: 1280, height: 720 } }
    expect(matchDisplay([LAPTOP, smaller], picked)).toBe(-1)
  })

  it("saves whether the name was the display's own at the pick", async () => {
    monitors.list = [LAPTOP, PROJECTOR, OTHER_EPSON]
    expect(await pickScreen("live", displayKey(PROJECTOR))).toBe(true)
    expect(useOutputStore.getState().monitor).toMatchObject({ nameUnique: false })
    monitors.list = [LAPTOP, PROJECTOR]
    expect(await pickScreen("live", displayKey(PROJECTOR))).toBe(true)
    expect(useOutputStore.getState().monitor).toMatchObject({ nameUnique: true })
    const slot = display("\\\\.\\DISPLAY2", 1920)
    monitors.list = [LAPTOP, slot]
    expect(await pickScreen("live", displayKey(slot))).toBe(true)
    expect(useOutputStore.getState().monitor).toMatchObject({ nameUnique: false })
  })
})

describe("picking a display in Screens", () => {
  it("uses the picked display even when its place in the list changed", async () => {
    const TV = display("Samsung TV", 3840)
    // The menu was read as [laptop, projector, TV]. The projector goes, so
    // the TV is index 1 now, not 2.
    monitors.list = [LAPTOP, TV]
    useOutputStore.setState({ monitorIndex: 0 })
    expect(await pickScreen("live", displayKey(TV))).toBe(true)
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("refuses a display that left while the menu was open", async () => {
    // The projector was picked from the old menu. Its old index, 1, now
    // points at another display.
    monitors.list = [LAPTOP, display("Samsung TV", 3840)]
    useOutputStore.setState({ monitorIndex: 0 })
    await openScreen()
    expect(await pickScreen("live", displayKey(PROJECTOR))).toBe(false)
    expect(useOutputStore.getState().monitorIndex).toBe(0)
    expect(show).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith("The displays changed", {
      detail: "That display isn't connected now. Pick again from the updated list.",
    })
  })

  it("refuses a pick two displays match", async () => {
    // Mirrored displays share a name, place and size.
    monitors.list = [LAPTOP, PROJECTOR, PROJECTOR]
    useOutputStore.setState({ monitorIndex: 0 })
    expect(await pickScreen("live", displayKey(PROJECTOR))).toBe(false)
    expect(useOutputStore.getState().monitorIndex).toBe(0)
    expect(error).toHaveBeenCalledWith("The displays changed", {
      detail: "Two displays match that choice. Pick again from the updated list.",
    })
  })

  it("says so when the window lands somewhere other than the picked display", async () => {
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ monitorIndex: 1 })
    await openScreen()
    // Between the pick and the move, the backend's list changed and index 2
    // now names another display.
    show.mockResolvedValue({ chosen: true, display: LAPTOP, index: 0, on: LAPTOP })
    expect(await pickScreen("live", displayKey(TV))).toBe(false)
    expect(show).toHaveBeenCalledWith("live", { ...TV, nameUnique: true }, true)
    expect(error).toHaveBeenCalledWith("Couldn't move the room screen", {
      detail: "The displays changed while it moved. Choose the screen again.",
    })
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("keeps a pick the backend found on another port since", async () => {
    useOutputStore.setState({ monitorIndex: 0 })
    await openScreen()
    // Between the pick and the move, the projector moved to another port.
    // The backend finds it by its name and size, and the window lands there.
    const moved = display("Epson Projector", 3840)
    show.mockResolvedValue({ chosen: true, display: moved, index: 1, on: moved })
    expect(await pickScreen("live", displayKey(PROJECTOR))).toBe(true)
    expect(error).not.toHaveBeenCalled()
    expect(useOutputStore.getState()).toMatchObject({
      monitorIndex: 1,
      monitor: { name: "Epson Projector", position: { x: 3840, y: 0 }, nameUnique: true },
    })
  })

  it("keeps the pick at the index the backend found the display at", async () => {
    const TV = display("Samsung TV", 3840)
    monitors.list = [LAPTOP, PROJECTOR, TV]
    await openScreen()
    // The backend's list has the TV first by the time it moves.
    show.mockResolvedValue({ chosen: true, display: TV, index: 0, on: TV })
    expect(await pickScreen("live", displayKey(TV))).toBe(true)
    expect(useOutputStore.getState().monitorIndex).toBe(0)
  })
})
