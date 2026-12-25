import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * What output.json holds across starts of Hark. Each start loads fresh
 * modules, so the output store hydrates again from the saved file, as the
 * real app does. The fake backend places windows as the Rust show command
 * does: on the named display, or on the index when none is named.
 */
const { backend, disk, invoke, heard } = vi.hoisted(() => {
  const backend = {
    list: [] as unknown[],
    /** The primary display: the first in the list unless a test names one, or null for none. */
    primary: undefined as unknown,
    /** The display Hark's own window is on. */
    current: null as unknown,
    /** The display list can't be read. */
    broken: false,
  }
  const disk = new Map<string, unknown>()
  const heard = new Map<string, (e: { payload: unknown }) => void>()
  type D = { name: string | null; position: { x: number }; size: { width: number } }
  const key = (d: D) => `${d.name}@${d.position.x} ${d.size.width}`
  type Args = { monitorIndex: number; display: D | null; confirm: boolean }
  const invoke = vi.fn((cmd: string, args?: Args) => {
    if (cmd === "show_live_output" || cmd === "show_stage_display") {
      const list = backend.list as D[]
      let index = args!.monitorIndex
      if (args!.display) index = list.findIndex((d) => key(d) === key(args!.display!))
      const display = list[index] ?? list[0] ?? null
      return Promise.resolve({
        chosen: index in list,
        display,
        index: display ? list.indexOf(display) : null,
        on: display,
      })
    }
    if (cmd === "live_output_is_open" || cmd === "stage_display_is_open") {
      return Promise.resolve(false)
    }
    if (cmd === "set_live_output") {
      // The room window answers a push with a cut once it puts it up.
      const { cut } = (args as unknown as { payload: { cut?: number } }).payload
      if (cut !== undefined) {
        void Promise.resolve().then(() => heard.get("live-output-applied")?.({ payload: cut }))
      }
    }
    return Promise.resolve(null)
  })
  return { backend, disk, invoke, heard }
})

vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    heard.set(event, handler)
    return Promise.resolve(() => {
      if (heard.get(event) === handler) heard.delete(event)
    })
  }),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => {
  const pending = new Map<string, unknown>()
  return {
    load: vi.fn(() =>
      Promise.resolve({
        get: (k: string) => Promise.resolve(disk.get(k)),
        set: (k: string, v: unknown) => Promise.resolve(void pending.set(k, v)),
        save: () => {
          for (const [k, v] of pending) disk.set(k, v)
          pending.clear()
          return Promise.resolve()
        },
      }),
    ),
  }
})
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () =>
    backend.broken ? Promise.reject("no display list") : Promise.resolve(backend.list),
  primaryMonitor: () =>
    Promise.resolve(backend.primary === undefined ? (backend.list[0] ?? null) : backend.primary),
  currentMonitor: () => Promise.resolve(backend.current),
}))

const display = (name: string, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
})
const LAPTOP = display("Built-in Display", 0)
const PROJECTOR = display("Epson Projector", 1920)

let stop: () => void = () => {}

/** Start Hark as from cold: fresh modules, hydrate, then the watches. */
async function start() {
  stop()
  vi.resetModules()
  const { hydrateOutput, useOutputStore } = await import("@/stores/output-store")
  const { outputs, startOutputEvents } = await import("./outputs")
  const { pickScreen, startScreenWatch, displayKey } = await import("./screen-watch")
  await hydrateOutput()
  const offs = [startOutputEvents(), startScreenWatch()]
  stop = () => offs.forEach((off) => off())
  return { useOutputStore, outputs, pickScreen, displayKey }
}

const showCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "show_live_output")
/** Where the last Show asked for Stage to go. */
const stageAsk = () => invoke.mock.calls.filter(([cmd]) => cmd === "show_stage_display").at(-1)?.[1]

beforeEach(() => {
  vi.useFakeTimers()
  disk.clear()
  invoke.mockClear()
  backend.primary = undefined
  backend.current = null
  backend.broken = false
})

afterEach(() => {
  stop()
  stop = () => {}
  vi.useRealTimers()
})

describe("the first run's pick of a screen", () => {
  it("isn't saved by a Show on one display, so the next start picks the secondary", async () => {
    // At home on the laptop alone, the operator presses Show once.
    backend.list = [LAPTOP]
    const home = await start()
    await home.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(home.useOutputStore.getState().outputOpen).toBe(true)
    expect([...disk.keys()]).toEqual([])

    // At church the projector is plugged in. Show goes there, not over the
    // control window.
    backend.list = [LAPTOP, PROJECTOR]
    const church = await start()
    expect(church.useOutputStore.getState()).toMatchObject({ monitorIndex: 1, monitor: PROJECTOR })
    invoke.mockClear()
    await church.outputs.toggle("live")
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 1, display: PROJECTOR })
  })

  it("goes to a display plugged in after the start, while none is picked", async () => {
    backend.list = [LAPTOP]
    const app = await start()
    // The projector is plugged in once Hark is running.
    backend.list = [LAPTOP, PROJECTOR]
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 1, display: PROJECTOR })
    expect([...disk.keys()]).toEqual([])
  })

  it("keeps Main off the display Stage is on", async () => {
    const SIDE = display("Side Screen", 3840)
    backend.list = [LAPTOP]
    const app = await start()
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    app.useOutputStore.setState({ shownOn: { live: null, stage: PROJECTOR } })
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 2, display: SIDE })
  })

  it("fills in the display for a pick saved with only its index", async () => {
    disk.set("monitorIndex", 1)
    backend.list = [LAPTOP, PROJECTOR]
    const app = await start()
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(disk.get("monitorIndex")).toBe(1)
    // Named after the fact, not picked, so its name never finds it elsewhere.
    expect(disk.get("monitor")).toEqual({ ...PROJECTOR, nameUnique: false })
  })

  it("is replaced and saved once the operator picks a screen", async () => {
    backend.list = [LAPTOP, PROJECTOR]
    const app = await start()
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect([...disk.keys()]).toEqual([])

    // A pick on the open screen moves it, and the pick is kept.
    await app.pickScreen("live", app.displayKey(LAPTOP))
    await vi.advanceTimersByTimeAsync(0)
    expect(disk.get("monitorIndex")).toBe(0)
    // No other display had its name at the pick, and that is saved with it.
    expect(disk.get("monitor")).toEqual({ ...LAPTOP, nameUnique: true })
    // Nothing was picked for the stage screen, so nothing is saved for it.
    expect(disk.has("stageMonitorIndex")).toBe(false)

    const next = await start()
    expect(next.useOutputStore.getState()).toMatchObject({
      monitorIndex: 0,
      monitor: { ...LAPTOP, nameUnique: true },
    })
  })
})

describe("a projector arranged left of the laptop", () => {
  const LEFT = display("Epson Projector", 0)
  const RIGHT = display("Built-in Display", 1920)

  it.each([
    ["is the primary display", { primary: RIGHT }],
    ["has Hark's window, where no display is primary", { primary: null, current: RIGHT }],
  ])("gets Main when the laptop %s", async (_, known) => {
    Object.assign(backend, { list: [LEFT, RIGHT], ...known })
    const app = await start()
    await app.outputs.toggle("live")
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 0, display: LEFT })
    // With no third display, Stage goes over the laptop, never over the room.
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 1, display: null })
  })

  it("gets Main when it is plugged in after a Show over the laptop", async () => {
    backend.list = [LAPTOP]
    const app = await start()
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    await app.outputs.toggle("live")
    expect(app.useOutputStore.getState().outputOpen).toBe(false)
    Object.assign(backend, { list: [LEFT, RIGHT], primary: RIGHT })
    invoke.mockClear()
    await app.outputs.toggle("live")
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 0, display: LEFT })
  })
})

it("saves a screen picked after a start that couldn't read the displays", async () => {
  Object.assign(backend, { list: [LAPTOP, PROJECTOR], broken: true })
  const app = await start()
  backend.broken = false
  await app.outputs.toggle("live")
  await app.pickScreen("live", app.displayKey(PROJECTOR))
  await vi.advanceTimersByTimeAsync(0)
  expect(disk.get("monitor")).toMatchObject(PROJECTOR)
})

describe("Stage's display before one is picked", () => {
  const SIDE = display("Side Screen", 3840)

  it("is a free third display, not the operator's own or the room's", async () => {
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    const app = await start()
    // The Screens window says where Stage will go before it is shown.
    expect(app.useOutputStore.getState().stageMonitor).toMatchObject(SIDE)
    await app.outputs.toggle("stage")
    await vi.advanceTimersByTimeAsync(0)
    expect(stageAsk()).toMatchObject({ monitorIndex: 2, display: SIDE })
    await app.outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(showCalls()[0][1]).toMatchObject({ monitorIndex: 1, display: PROJECTOR })
    expect([...disk.keys()]).toEqual([])
  })

  it("is found among displays plugged in after the start", async () => {
    backend.list = [LAPTOP]
    const app = await start()
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 2, display: SIDE })
  })

  it("is never the only secondary one, which is kept for Main", async () => {
    backend.list = [LAPTOP]
    const app = await start()
    backend.list = [LAPTOP, PROJECTOR]
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 0, display: null })
  })

  it("stays off Main's display when that one has moved", async () => {
    disk.set("monitorIndex", 1)
    disk.set("monitor", { ...PROJECTOR, nameUnique: true })
    const moved = display("Epson Projector", 3840)
    backend.list = [LAPTOP, display("Side Screen", 1920), moved]
    const app = await start()
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 1, display: { name: "Side Screen" } })
  })

  it("is looked for again once the last one is unplugged", async () => {
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    const app = await start()
    backend.list = [LAPTOP, PROJECTOR]
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 0, display: null })
  })

  it("is the operator's own once every other one is unplugged", async () => {
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    const app = await start()
    backend.list = [LAPTOP]
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 0, display: null })
  })

  it("leaves a display the operator picked alone", async () => {
    disk.set("stageMonitorIndex", 0)
    disk.set("stageMonitor", { ...LAPTOP, nameUnique: true })
    backend.list = [LAPTOP, PROJECTOR, SIDE]
    const app = await start()
    await app.outputs.toggle("stage")
    expect(stageAsk()).toMatchObject({ monitorIndex: 0, display: LAPTOP })
  })
})
