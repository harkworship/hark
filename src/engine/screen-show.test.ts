import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The real outputs engine and screen watch together, against a fake backend
 * that places windows the way the Rust show command does: on the named
 * display wherever it now is, refused when it is gone, or on the saved index
 * when no display is named.
 */
const { backend, invoke, saved } = vi.hoisted(() => {
  const backend = {
    list: [] as unknown[],
    /** Shows waiting for their reply, oldest first. */
    pending: [] as Array<() => void>,
    /** Hold show replies until the test lets them go. */
    hold: false,
  }
  const saved = new Map<string, unknown>()
  const key = (d: { name: string | null; position: { x: number }; size: { width: number } }) =>
    `${d.name}@${d.position.x} ${d.size.width}`
  const place = (args: { monitorIndex: number; display: unknown }) => {
    const list = backend.list as Parameters<typeof key>[0][]
    let index = args.monitorIndex
    if (args.display) {
      const want = key(args.display as Parameters<typeof key>[0])
      const found = list.flatMap((d, i) => (key(d) === want ? [i] : []))
      if (found.length !== 1) {
        return Promise.reject("That display isn't connected now. Choose the screen again.")
      }
      index = found[0]
    }
    const display = list[index] ?? list[0] ?? null
    return Promise.resolve({
      chosen: index in list,
      display,
      index: display ? list.indexOf(display) : null,
      on: display,
    })
  }
  const invoke = vi.fn((cmd: string, args?: { monitorIndex: number; display: unknown }) => {
    if (cmd === "show_live_output" || cmd === "show_stage_display") {
      if (!backend.hold) return place(args!)
      return new Promise((resolve) => backend.pending.push(() => resolve(place(args!))))
    }
    if (cmd === "live_output_is_open" || cmd === "stage_display_is_open") {
      return Promise.resolve(false)
    }
    return Promise.resolve(null)
  })
  return { backend, invoke, saved }
})

vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(saved.get(k)),
      set: vi.fn(),
      save: vi.fn(),
    }),
  ),
}))
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () => Promise.resolve(backend.list),
  primaryMonitor: () => Promise.resolve(backend.list[0] ?? null),
}))

import { useOutputStore, hydrateOutput } from "@/stores/output-store"
import { island } from "./island"
import { outputs, startOutputEvents } from "./outputs"
import { startScreenWatch, WATCH_MS } from "./screen-watch"

const display = (name: string, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
})
const LAPTOP = display("Built-in Display", 0)
const PROJECTOR = display("Epson Projector", 1920)
const TV = display("Samsung TV", 3840)

/** The island's notice: title and detail. */
const notice = () => {
  const n = island.get().notice
  return n ? { title: n.title, detail: n.detail } : null
}
const lost = () => island.get().screenLost
const showCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "show_live_output")

let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  island.reset()
  invoke.mockClear()
  backend.list = [LAPTOP, PROJECTOR]
  backend.pending = []
  backend.hold = false
  useOutputStore.setState({
    monitorIndex: 1,
    monitor: PROJECTOR,
    outputOpen: false,
    stageMonitorIndex: 0,
    stageMonitor: null,
    stageOpen: false,
    shownOn: { live: null, stage: null },
  })
  const offOutputs = startOutputEvents()
  const offWatch = startScreenWatch()
  stop = () => {
    offWatch()
    offOutputs()
  }
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe("showing a screen on the picked display", () => {
  it("goes to the picked display after the list reorders, not to its old index", async () => {
    // Picked at index 1 while closed. The TV was plugged in ahead of it since.
    backend.list = [LAPTOP, TV, PROJECTOR]
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)

    expect(showCalls()[0][1]).toEqual({ monitorIndex: 1, display: PROJECTOR })
    expect(useOutputStore.getState().shownOn.live).toEqual(PROJECTOR)
    // The watch follows the projector, so its new place is kept.
    expect(useOutputStore.getState().monitorIndex).toBe(2)
    // Unplugging the TV, which sits at the old index, doesn't count as a loss.
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("refuses to show when the picked display is gone, and says so", async () => {
    backend.list = [LAPTOP, TV]
    await outputs.toggle("live")

    expect(useOutputStore.getState().outputOpen).toBe(false)
    expect(notice()).toEqual({
      title: "Could not change the output",
      detail: "That display isn't connected now. Choose the screen again.",
    })
  })

  it("opens settings saved with only an index on that index", async () => {
    saved.set("monitorIndex", 1)
    await hydrateOutput()
    expect(useOutputStore.getState().monitor).toBeNull()

    await outputs.toggle("live")
    expect(showCalls()[0][1]).toEqual({ monitorIndex: 1, display: null })
    expect(useOutputStore.getState().outputOpen).toBe(true)
    // Once the watch sees where it is, the display itself is kept.
    await vi.advanceTimersByTimeAsync(0)
    expect(useOutputStore.getState().monitor).toEqual(PROJECTOR)
  })
})

describe("hiding a screen while a show is still out", () => {
  async function loseAndReturn() {
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()
    // The projector comes back. The move back waits on the backend.
    backend.hold = true
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(backend.pending).toHaveLength(1)
  }

  it("keeps the screen closed and never says it is back", async () => {
    await loseAndReturn()
    await outputs.hide("live")
    expect(useOutputStore.getState().outputOpen).toBe(false)

    backend.pending.shift()!()
    await vi.advanceTimersByTimeAsync(0)
    expect(useOutputStore.getState().outputOpen).toBe(false)
    expect(notice()?.title).not.toBe("Screen is back")
    expect(lost()).toBeNull()
  })

  it("shows normally again after the hide", async () => {
    await loseAndReturn()
    await outputs.hide("live")
    backend.pending.shift()!()
    await vi.advanceTimersByTimeAsync(0)

    backend.hold = false
    await outputs.toggle("live")
    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(useOutputStore.getState().shownOn.live).toEqual(PROJECTOR)
  })
})
