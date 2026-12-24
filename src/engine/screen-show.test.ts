import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The real outputs engine and screen watch together, against a fake backend
 * that places windows the way the Rust show command does: on the named
 * display wherever it now is, refused when it is gone, or on the saved index
 * when no display is named.
 */
const { backend, invoke, saved, heard } = vi.hoisted(() => {
  const backend = {
    list: [] as unknown[],
    /** Shows waiting for their reply, oldest first. */
    pending: [] as Array<() => void>,
    /** Hold show replies until the test lets them go. */
    hold: false,
    /**
     * The window never reports its new display, as under a compositor that
     * ignores the move. A show that doesn't turn the read-back off then
     * waits until the test lets it go. One that does returns at once.
     */
    stuck: false,
    /** The room window is up, as when this window reloads under it. */
    open: false,
    /** The display the backend last showed the room window on. */
    shownOn: null as unknown,
    /** That show's read-back is still running. */
    checking: false,
    /** That show found the chosen display. */
    shownChosen: true,
    /**
     * What that show read back: the display the window reported, null when
     * it reported none, or undefined when no read-back was asked for.
     */
    readBack: undefined as unknown,
    /** What the room window put up, in order, as it applies pushes. */
    applied: [] as unknown[],
    /** The frame the backend holds for the room screen. */
    frame: null as unknown,
    /** Refuse pushes, as when the backend can't take a frame. */
    refuse: false,
  }
  const saved = new Map<string, unknown>()
  const heard = new Map<string, (e: { payload: unknown }) => void>()
  const key = (d: { name: string | null; position: { x: number }; size: { width: number } }) =>
    `${d.name}@${d.position.x} ${d.size.width}`
  type Args = { monitorIndex: number; display: unknown; confirm: boolean }
  const place = (args: Args) => {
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
      on: args.confirm ? display : null,
      checking: backend.checking,
    })
  }
  const invoke = vi.fn((cmd: string, args?: Args) => {
    if (cmd === "show_live_output" || cmd === "show_stage_display") {
      if (!backend.hold && !(backend.stuck && args!.confirm !== false)) return place(args!)
      return new Promise((resolve) => backend.pending.push(() => resolve(place(args!))))
    }
    if (cmd === "live_output_is_open") return Promise.resolve(backend.open)
    if (cmd === "live_output_shown_on") {
      if (!backend.open || !backend.shownOn) return Promise.resolve(null)
      return Promise.resolve({
        display: backend.shownOn,
        chosen: backend.shownChosen,
        checked: backend.readBack !== undefined && !backend.checking,
        pending: backend.checking,
        on: backend.checking ? null : (backend.readBack ?? null),
      })
    }
    if (cmd === "set_live_output") {
      if (backend.refuse) return Promise.reject("The backend didn't take the frame.")
      // The backend keeps the frame and tells every window. The room window
      // puts it up, and answers a push with a cut.
      const { payload } = args as unknown as { payload: { cut?: number } }
      backend.frame = payload
      void Promise.resolve().then(() => heard.get("live-output-changed")?.({ payload }))
      backend.applied.push(payload)
      if (payload.cut !== undefined) {
        const cut = payload.cut
        void Promise.resolve().then(() => heard.get("live-output-applied")?.({ payload: cut }))
      }
      return Promise.resolve(null)
    }
    if (cmd === "get_live_output") return Promise.resolve(backend.frame)
    if (cmd === "live_output_follow") {
      // Kept only while the backend still holds the display it moved from.
      const { from, to } = args as unknown as { from: Parameters<typeof key>[0]; to: unknown }
      const was = backend.shownOn as Parameters<typeof key>[0] | null
      if (was && key(was) === key(from)) backend.shownOn = to
      return Promise.resolve(null)
    }
    if (cmd === "stage_display_is_open") return Promise.resolve(false)
    return Promise.resolve(null)
  })
  return { backend, invoke, saved, heard }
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
  currentMonitor: () => Promise.resolve(null),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { SHOWN_AS_ASKED, useOutputStore, hydrateOutput } from "@/stores/output-store"
import { island } from "./island"
import { outputs, PENDING_WAIT_MS, startOutputEvents } from "./outputs"
import { chooseScreen, retryScreen, startScreenWatch, WATCH_MS } from "./screen-watch"

const display = (name: string, x: number) => ({
  name,
  position: { x, y: 0 },
  size: { width: 1920, height: 1080 },
})
const LAPTOP = display("Built-in Display", 0)
const PROJECTOR = display("Epson Projector", 1920)
const TV = display("Samsung TV", 3840)

/** The island's notice: title and detail. Errors pile up apart from the short notice. */
const notice = () => {
  const n = island.get().notice ?? island.get().errors.at(-1)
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
  backend.stuck = false
  backend.open = false
  backend.shownOn = null
  backend.checking = false
  backend.shownChosen = true
  backend.readBack = undefined
  backend.applied = []
  backend.frame = null
  backend.refuse = false
  useOutputStore.setState({
    monitorIndex: 1,
    monitor: PROJECTOR,
    outputOpen: false,
    stageMonitorIndex: 0,
    stageMonitor: null,
    stageOpen: false,
    shownOn: { live: null, stage: null },
    shownAs: { live: SHOWN_AS_ASKED, stage: SHOWN_AS_ASKED },
    retainedOnAir: false,
    retainedTitle: null,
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

    expect(showCalls()[0][1]).toEqual({ monitorIndex: 1, display: PROJECTOR, confirm: false })
    expect(useOutputStore.getState().shownOn.live).toEqual(PROJECTOR)
    // The watch follows the projector, so its new place is kept.
    expect(useOutputStore.getState().monitorIndex).toBe(2)
    // Unplugging the TV, which sits at the old index, doesn't count as a loss.
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("says so when a plain Show turns out to be on another display", async () => {
    backend.shownOn = PROJECTOR
    backend.checking = true
    await outputs.toggle("live")
    backend.open = true
    // The Show is answered at once, before the window has landed.
    expect(useOutputStore.getState().outputOpen).toBe(true)
    await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
    expect(lost()).toBeNull()

    backend.checking = false
    backend.readBack = LAPTOP
    await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
    expect(lost()?.screens).toMatchObject([
      { screen: "live", name: "Epson Projector", why: "unconfirmed" },
    ])
    expect(useOutputStore.getState().monitor).toMatchObject(PROJECTOR)
  })

  it.each([
    ["lands where it was sent", PROJECTOR],
    ["can't be told", undefined],
  ])("says nothing when a plain Show %s", async (_, readBack) => {
    backend.shownOn = PROJECTOR
    backend.checking = true
    await outputs.toggle("live")
    backend.open = true
    backend.checking = false
    backend.readBack = readBack
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(invoke).toHaveBeenCalledWith("live_output_shown_on")
    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(lost()).toBeNull()
  })

  it("doesn't report a refused move as a confirmed placement", async () => {
    backend.list = [LAPTOP, PROJECTOR, TV]
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    invoke.mockResolvedValueOnce({ chosen: true, display: TV, index: 2, on: PROJECTOR })
    expect(await chooseScreen("live", 2, TV)).toBe(false)
    expect(useOutputStore.getState().shownAs.live.unconfirmed).toBe(true)
    expect(useOutputStore.getState().monitor).toMatchObject(PROJECTOR)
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
    expect(showCalls()[0][1]).toEqual({ monitorIndex: 1, display: null, confirm: false })
    expect(useOutputStore.getState().outputOpen).toBe(true)
    // Once the watch sees where it is, the display itself is kept. It was
    // never picked by name, so its name won't find it elsewhere.
    await vi.advanceTimersByTimeAsync(0)
    expect(useOutputStore.getState().monitor).toEqual({ ...PROJECTOR, nameUnique: false })
  })

  it("doesn't keep the primary display as the choice when the indexed one is off", async () => {
    // Settings saved with only an index. The projector is off at Show, so
    // the backend puts the window on the laptop.
    useOutputStore.setState({
      monitor: null,
      monitorIndex: 1,
      picked: { live: true, stage: false },
    })
    backend.list = [LAPTOP]
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(useOutputStore.getState().monitor).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(1)
    expect(notice()).toEqual({
      title: "The chosen display isn't connected",
      detail:
        "The room screen went to Built-in Display for now. That display isn't kept as its choice.",
    })
  })
})

describe("waiting for the window to report its display", () => {
  it("doesn't hold up Show from the button", async () => {
    backend.stuck = true
    void outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    // The reply came without the read-back, so the button says the screen is
    // open at once.
    expect(showCalls()[0][1]).toMatchObject({ confirm: false })
    expect(backend.pending).toHaveLength(0)
    expect(useOutputStore.getState().outputOpen).toBe(true)
  })

  it("is asked for when the watch moves a screen back", async () => {
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(showCalls().at(-1)![1]).toMatchObject({ display: PROJECTOR, confirm: true })
    expect(notice()?.title).toBe("Screen is back")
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

describe("a room screen left up while this window reloads", () => {
  /** Start the engines again, as a reload of this window does. */
  async function reload() {
    stop()
    useOutputStore.setState({ outputOpen: false, shownOn: { live: null, stage: null } })
    useBroadcastStore.setState({
      program: null,
      programMedia: null,
      programSlide: null,
      programCountdown: null,
    })
    const offOutputs = startOutputEvents()
    const offWatch = startScreenWatch()
    stop = () => {
      offWatch()
      offOutputs()
    }
    await vi.advanceTimersByTimeAsync(0)
  }

  const frameSent = () => invoke.mock.calls.some(([cmd]) => cmd === "set_live_output")

  it("shows the screen as lost when its display went during the reload", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    // The projector was unplugged. The TV now sits at its old index.
    backend.list = [LAPTOP, TV]
    await reload()

    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(lost()?.screens).toEqual([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: true, why: "missing" },
    ])
    expect(showCalls()).toHaveLength(0)
  })

  it("never finds a choice saved as one of two by its name, lost during the reload", async () => {
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: false } })
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.list = [LAPTOP]
    await reload()
    expect(lost()?.screens).toMatchObject([{ screen: "live", why: "missing" }])

    // The other of the two identical projectors is plugged in.
    backend.list = [LAPTOP, display("Epson Projector", 3840)]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(showCalls()).toHaveLength(0)
    expect(lost()?.screens).toMatchObject([{ screen: "live", why: "missing" }])
  })

  it("finds a projector that moved in the layout while this window reloaded", async () => {
    // The backend still has the projector where it was shown. A TV was
    // added to its left meanwhile.
    const moved = display("Epson Projector", 3840)
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.list = [LAPTOP, display("Samsung TV", 1920), moved]
    await reload()

    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(2)
    expect(useOutputStore.getState().monitor).toEqual({ ...moved, nameUnique: true })
    // The backend now knows where it is, for the next reload.
    expect(backend.shownOn).toEqual(moved)
  })

  it("finds a display the watch followed in the layout after a reload", async () => {
    // Settings saved with only an index, so the name was never trusted at a
    // pick. The watch follows the display while it is up.
    useOutputStore.setState({
      monitor: null,
      monitorIndex: 1,
      picked: { live: true, stage: false },
    })
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.open = true
    backend.shownOn = PROJECTOR
    const moved = display("Epson Projector", 3840)
    backend.list = [LAPTOP, display("Samsung TV", 1920), moved]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(useOutputStore.getState().monitorIndex).toBe(2)

    await reload()
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(2)
  })

  it("sends Program when a hidden room window is shown again", async () => {
    // A verse was on air. The room window is hidden, and this window reloads.
    backend.frame = { verse: { reference: "John 3:16" } }
    await reload()
    expect(useOutputStore.getState().retainedOnAir).toBe(true)
    expect(useOutputStore.getState().outputOpen).toBe(false)

    invoke.mockClear()
    await outputs.toggle("live")
    // Program is empty. The hidden window still holds the old verse, so
    // showing it without a push would put that verse in the room.
    expect(frameSent()).toBe(true)
  })

  it("puts Program up in the hidden room window before it shows", async () => {
    backend.frame = { verse: { reference: "John 3:16" } }
    await reload()

    invoke.mockClear()
    await outputs.toggle("live")
    const cmds = invoke.mock.calls.map(([cmd]) => cmd)
    // Program goes first, as a cut, and nothing follows the show.
    expect(cmds.filter((c) => c === "set_live_output" || c === "show_live_output")).toEqual([
      "set_live_output",
      "show_live_output",
    ])
    expect(backend.applied).toEqual([
      expect.objectContaining({ verse: null, cut: expect.any(Number) }),
    ])
  })

  it("names what the room kept on a screen lost during the reload", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.frame = { verse: { reference: "John 3:16" } }
    backend.list = [LAPTOP]
    await reload()

    expect(lost()?.screens).toEqual([
      {
        screen: "live",
        name: "Epson Projector",
        onScreen: "John 3:16",
        kept: true,
        why: "missing",
      },
    ])
  })

  it("names what the room kept when its display goes after the reload", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.frame = { verse: { reference: "John 3:16" } }
    await reload()
    expect(lost()).toBeNull()

    // Program here is still empty. The room shows the verse it kept.
    backend.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toEqual([
      {
        screen: "live",
        name: "Epson Projector",
        onScreen: "John 3:16",
        kept: true,
        why: "missing",
      },
    ])
  })

  it("warns when the last show was read back on another display", async () => {
    // Before the reload, a show sent the window to the projector and read it
    // back on the laptop.
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.readBack = LAPTOP
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await reload()

    expect(lost()?.screens).toEqual([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: true, why: "unconfirmed" },
    ])
    expect(showCalls()).toHaveLength(0)

    // Try again sends it to the projector once more, and checks it.
    retryScreen("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(showCalls().at(-1)![1]).toMatchObject({ display: PROJECTOR, confirm: true })
    expect(lost()).toBeNull()
  })

  it("warns when a read-back still running at the reload ends elsewhere", async () => {
    // A move to the projector was being checked when this window reloaded.
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.checking = true
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await reload()
    expect(lost()).toBeNull()

    // The read-back ends with the window still on the laptop.
    backend.checking = false
    backend.readBack = LAPTOP
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toEqual([
      { screen: "live", name: "Epson Projector", onScreen: null, kept: true, why: "unconfirmed" },
    ])
    expect(showCalls()).toHaveLength(0)
  })

  it("doesn't warn when a running read-back ends elsewhere while a pick moves the screen", async () => {
    // A move to the projector was being checked when this window reloaded.
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.checking = true
    backend.list = [LAPTOP, PROJECTOR, TV]
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await reload()
    expect(lost()).toBeNull()

    // The operator picks the TV. The move waits on the backend.
    backend.hold = true
    const picked = chooseScreen("live", 2, TV)
    await vi.advanceTimersByTimeAsync(0)
    expect(backend.pending).toHaveLength(1)

    // The old read-back ends with the window on the laptop while the move is out.
    backend.checking = false
    backend.readBack = LAPTOP
    await vi.advanceTimersByTimeAsync(PENDING_WAIT_MS)
    expect(useOutputStore.getState().shownAs.live.unconfirmed).toBe(true)
    // The move settles where the window is, so the card doesn't come up.
    expect(lost()).toBeNull()

    backend.pending.shift()!()
    expect(await picked).toBe(true)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(2)
  })

  it("trusts a show that was read back where it was sent", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.readBack = PROJECTOR
    await reload()
    expect(lost()).toBeNull()
  })

  it("doesn't keep a display the backend fell back to, after a reload", async () => {
    // Settings saved with only an index. The backend fell back to the laptop,
    // which now sits at that index.
    useOutputStore.setState({
      monitor: null,
      monitorIndex: 1,
      picked: { live: true, stage: false },
    })
    backend.open = true
    backend.shownOn = LAPTOP
    backend.shownChosen = false
    backend.list = [TV, LAPTOP]
    await reload()
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    expect(useOutputStore.getState().monitor).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("keeps the frame the room kept when the watch moves the screen back", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.frame = { verse: { reference: "John 3:16" } }
    backend.list = [LAPTOP]
    await reload()
    expect(useOutputStore.getState().retainedOnAir).toBe(true)
    expect(lost()).not.toBeNull()

    invoke.mockClear()
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(showCalls()).toHaveLength(1)
    expect(notice()?.title).toBe("Screen is back")
    // Program here is empty. Pushing it would blank the room's frame.
    expect(frameSent()).toBe(false)
  })

  it("still sends Program when something is on air", async () => {
    backend.open = true
    backend.shownOn = PROJECTOR
    backend.frame = { verse: { reference: "John 3:16" } }
    backend.list = [LAPTOP]
    await reload()
    useBroadcastStore.setState({ program: { reference: "Psalm 23:1", segments: [] } })

    invoke.mockClear()
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(showCalls()).toHaveLength(1)
    expect(frameSent()).toBe(true)
  })
})

describe("the choice the watch keeps", () => {
  it("doesn't keep the display the backend fell back to when the list reorders first", async () => {
    // Settings saved with only an index. The projector is off at Show, so
    // the backend puts the window on the laptop.
    useOutputStore.setState({
      monitor: null,
      monitorIndex: 1,
      picked: { live: true, stage: false },
    })
    backend.list = [LAPTOP]
    backend.hold = true
    void outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.pending.shift()!()
    // A TV is plugged in before the watch first looks. The laptop now sits
    // at the saved index.
    backend.list = [TV, LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    expect(useOutputStore.getState().outputOpen).toBe(true)
    expect(useOutputStore.getState().monitor).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(1)
  })

  it("leaves the choice when a display it never chose comes back", async () => {
    // Nothing sits at the saved index, so the window went to the laptop.
    useOutputStore.setState({
      monitor: null,
      monitorIndex: 5,
      picked: { live: true, stage: false },
    })
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.list = [PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).not.toBeNull()
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(notice()?.title).toBe("Screen is back")

    expect(useOutputStore.getState().monitor).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(5)
  })

  it("keeps a moved projector when a twin takes its old place", async () => {
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.shownOn = PROJECTOR
    // The projector moves to another port. Its name alone finds it.
    const moved = display("Epson Projector", 3840)
    backend.list = [LAPTOP, moved]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(useOutputStore.getState().monitor).toEqual({ ...moved, nameUnique: true })

    // A second projector of the same model is plugged in where the first was.
    backend.list = [LAPTOP, PROJECTOR, moved]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()).toBeNull()
    expect(useOutputStore.getState().monitorIndex).toBe(2)
    expect(useOutputStore.getState().monitor).toEqual({ ...moved, nameUnique: false })
    expect(backend.shownOn).toEqual(moved)
  })

  it("remembers a twin that left, so its name never finds the other one", async () => {
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.open = true
    backend.shownOn = PROJECTOR
    // A second projector of the same model comes and goes.
    const twin = display("Epson Projector", 3840)
    backend.list = [LAPTOP, PROJECTOR, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    backend.list = [LAPTOP, PROJECTOR]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    // One of the two went, and they look the same, so the watch warns.
    expect(lost()?.screens).toMatchObject([{ screen: "live", why: "unsure" }])
    // The operator checks and shows the screen again, so the watch starts
    // afresh with one projector in the list.
    await outputs.hide("live")
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    expect(lost()).toBeNull()

    // Now it goes, and the twin is plugged into another port.
    backend.list = [LAPTOP, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toMatchObject([{ screen: "live", why: "missing" }])
  })

  it("never finds a choice saved as one of two by its name alone", async () => {
    // The operator picked one of two identical projectors, so the name was
    // not its own. Hark starts again with only the chosen one connected.
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: false } })
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.open = true
    backend.shownOn = PROJECTOR
    // It goes, and the other one is plugged into another port.
    const twin = display("Epson Projector", 3840)
    backend.list = [LAPTOP, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)

    expect(lost()?.screens).toMatchObject([{ screen: "live", why: "missing" }])
    expect(notice()?.title).not.toBe("Screen is back")
    expect(useOutputStore.getState().monitor).toEqual({ ...PROJECTOR, nameUnique: false })
  })

  it("counts a twin already there when the watch begins", async () => {
    useOutputStore.setState({ monitor: { ...PROJECTOR, nameUnique: true } })
    const twin = display("Epson Projector", 3840)
    backend.list = [LAPTOP, PROJECTOR, twin]
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    backend.open = true
    backend.shownOn = PROJECTOR
    // The projector goes before the watch looks again. The twin is left,
    // and its name alone must not find it.
    backend.list = [LAPTOP, twin]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toMatchObject([{ screen: "live" }])
  })
})

describe("what the lost card says was on screen", () => {
  const verse = (reference: string) => ({ reference, segments: [{ text: reference }] })

  it("names the frame the backend took, as last sent, when a Take never reached it", async () => {
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    useBroadcastStore.getState().setProgram(verse("Psalm 23:1"))
    await vi.advanceTimersByTimeAsync(0)
    // The next Take changes Program here, but the backend refuses it, so the
    // room still has the psalm.
    backend.refuse = true
    useBroadcastStore.getState().setProgram(verse("John 3:16"))
    await vi.advanceTimersByTimeAsync(0)

    backend.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toEqual([
      {
        screen: "live",
        name: "Epson Projector",
        onScreen: "Psalm 23:1",
        kept: false,
        why: "missing",
      },
    ])
  })

  it("names Program, as last sent, once the backend took it", async () => {
    await outputs.toggle("live")
    await vi.advanceTimersByTimeAsync(0)
    useBroadcastStore.getState().setProgram(verse("John 3:16"))
    await vi.advanceTimersByTimeAsync(0)

    backend.list = [LAPTOP]
    await vi.advanceTimersByTimeAsync(WATCH_MS)
    expect(lost()?.screens).toEqual([
      {
        screen: "live",
        name: "Epson Projector",
        onScreen: "John 3:16",
        kept: false,
        why: "missing",
      },
    ])
  })
})
