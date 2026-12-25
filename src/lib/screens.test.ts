import { beforeEach, describe, expect, it, vi } from "vitest"
import { reportListenFailures } from "@/engine/tauri"
import { answerFrames, ASK_MS, followState, isOwnName, keepAsking, ROOM_ANSWERED } from "./screens"

const order: string[] = []
let fire: (payload: string) => void = () => {}
let listenFails = false
let answer: (value: string | null) => void = () => {}
let refuse: (error: unknown) => void = () => {}
const sent: unknown[][] = []

vi.mock("@tauri-apps/api/event", () => ({
  listen: (_event: string, handler: (e: { payload: string }) => void) => {
    order.push("listen")
    fire = (payload) => handler({ payload })
    if (listenFails) return Promise.reject("no event bus")
    return Promise.resolve(() => order.push("unlisten"))
  },
  emit: (...event: unknown[]) => {
    sent.push(event)
    return Promise.resolve()
  },
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => {
    order.push("fetch")
    return new Promise((resolve, reject) => {
      answer = resolve
      refuse = reject
    })
  },
}))

const settle = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  order.length = 0
  listenFails = false
  return () => vi.useRealTimers()
})

describe("followState", () => {
  it("asks over and over when it can't listen, and passes on only what changed", async () => {
    vi.useFakeTimers()
    listenFails = true
    const failed = vi.fn()
    const apply = vi.fn()
    const stop = reportListenFailures(failed, () => followState<string>("changed", "get", apply))
    await vi.advanceTimersByTimeAsync(0)
    for (const value of ["first", "first", "second"]) {
      answer(value)
      await vi.advanceTimersByTimeAsync(ASK_MS)
    }
    expect(apply.mock.calls).toEqual([
      ["first", false],
      ["second", true],
    ])
    expect(failed).not.toHaveBeenCalled()

    // Said once however long it lasts, and again when it breaks after working.
    const breaks = async () => {
      for (let tries = 0; tries < 4; tries++) {
        refuse("no answer")
        await vi.advanceTimersByTimeAsync(ASK_MS)
      }
    }
    await breaks()
    expect(failed.mock.calls).toEqual([[new Error("Could not read get: no answer")]])
    answer("second")
    await vi.advanceTimersByTimeAsync(ASK_MS)
    await breaks()
    expect(failed).toHaveBeenCalledTimes(2)

    order.length = 0
    stop()
    answer("late")
    await vi.advanceTimersByTimeAsync(ASK_MS * 3)
    expect(order).toEqual([])
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it("keeps trying to put up what failed when it can't listen, and says so once", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    listenFails = true
    const failed = vi.fn()
    const apply = vi.fn<(value: string | null) => void>()
    apply.mockImplementationOnce(() => {
      throw new Error("bad theme")
    })
    apply.mockImplementationOnce(() => {
      throw new Error("bad theme")
    })
    const stop = reportListenFailures(failed, () => followState<string>("changed", "get", apply))
    await vi.advanceTimersByTimeAsync(0)
    for (let n = 0; n < 4; n++) {
      answer("slide")
      await vi.advanceTimersByTimeAsync(ASK_MS)
    }
    expect(apply).toHaveBeenCalledTimes(3)
    expect(failed).toHaveBeenCalledTimes(1)
    stop()
  })

  it("reports a first read that fails, so an empty screen has a reason", async () => {
    const failed = vi.fn()
    const apply = vi.fn()
    reportListenFailures(failed, () => followState<string>("changed", "get", apply))
    await settle()
    refuse("no answer")
    await settle()
    refuse("still no answer")
    await settle()

    expect(failed.mock.calls).toEqual([[new Error("Could not read get: still no answer")]])
    expect(apply).not.toHaveBeenCalled()
  })

  it("reports content that can't be put up, on the first read and on a change", async () => {
    const failed = vi.fn()
    const broken = () => {
      throw new Error("bad theme")
    }
    reportListenFailures(failed, () => followState<string>("changed", "get", broken))
    await settle()
    answer("snapshot")
    await settle()
    const first = [new Error("Could not show changed: Error: bad theme")]
    expect(failed.mock.calls).toEqual([first])

    fire("next")
    expect(failed.mock.calls).toEqual([first, first])
  })

  it("reads once more when the first read fails, and says nothing if that works", async () => {
    const failed = vi.fn()
    const apply = vi.fn()
    reportListenFailures(failed, () => followState<string>("changed", "get", apply))
    await settle()
    refuse("no answer")
    await settle()
    answer("snapshot")
    await settle()

    expect(order).toEqual(["listen", "fetch", "fetch"])
    expect(apply.mock.calls).toEqual([["snapshot", false]])
    expect(failed).not.toHaveBeenCalled()
  })

  it("says nothing about a failed read once a change has brought everything", async () => {
    const failed = vi.fn()
    const apply = vi.fn()
    reportListenFailures(failed, () => followState<string>("changed", "get", apply))
    await settle()
    fire("newer")
    refuse("no answer")
    await settle()

    expect(order).toEqual(["listen", "fetch"])
    expect(apply.mock.calls).toEqual([["newer", true]])
    expect(failed).not.toHaveBeenCalled()
  })

  it("listens before it fetches and applies the snapshot when nothing changed", async () => {
    const apply = vi.fn()
    followState<string>("changed", "get", apply)
    await settle()
    expect(order).toEqual(["listen", "fetch"])

    answer("snapshot")
    await settle()
    expect(apply).toHaveBeenCalledWith("snapshot", false)
  })

  it("ignores a snapshot that lands after a newer change", async () => {
    const apply = vi.fn()
    followState<string>("changed", "get", apply)
    await settle()

    fire("newer")
    answer("older")
    await settle()
    expect(apply.mock.calls).toEqual([["newer", true]])
  })

  it("applies nothing once disposed", async () => {
    const apply = vi.fn()
    const stop = followState<string>("changed", "get", apply)
    await settle()
    stop()
    answer("late")
    await settle()
    expect(apply).not.toHaveBeenCalled()
    expect(order).toContain("unlisten")
  })
})

describe("isOwnName", () => {
  // The same table as the backend's, in live_output.rs.
  const SLOT_NAMES = [
    "HDMI-1",
    "HDMI-A-0",
    "DP-2",
    "DP-1-1",
    "DP-1.2",
    "eDP-1",
    "eDP1",
    "DVI-I-1",
    "VGA-1",
    "LVDS1",
    "DisplayPort-0",
    "Virtual-1",
    "XWAYLAND0",
    "USB-C-0",
    "Composite-1",
    "SVIDEO-1",
    "HEADLESS-1",
    "DUMMY0",
    "Unknown-1",
    "None-1",
    "default",
    "screen",
  ]
  const OWN_NAMES = [
    "Epson Projector",
    "DELL U2415",
    "LG HDR 4K",
    "Built-in Retina Display",
    "Monitor #41001",
    "S24F350",
    "0x08e2",
    "HDMI",
    "DP-",
    "DP-1.",
    "TV One",
  ]

  it.each(SLOT_NAMES)("doesn't count the X11 output name %s as the display's own", (name) => {
    expect(isOwnName(name)).toBe(false)
  })

  it.each(OWN_NAMES)("counts %s as the display's own name", (name) => {
    expect(isOwnName(name)).toBe(true)
  })
})

it("goes on asking after an ask that throws", async () => {
  vi.useFakeTimers()
  vi.spyOn(console, "error").mockImplementation(() => {})
  const ask = vi.fn(() => Promise.reject(new Error("broken")))
  const stop = keepAsking(ask)
  await vi.advanceTimersByTimeAsync(ASK_MS * 2)
  expect(ask).toHaveBeenCalledTimes(3)
  stop()
})

describe("the room's answer to a frame", () => {
  beforeEach(() => {
    sent.length = 0
    vi.useFakeTimers()
    return () => void vi.useRealTimers()
  })

  it("goes out a second later, once the frame before it has left", () => {
    const answer = answerFrames()
    answer(4)
    vi.advanceTimersByTime(999)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([[ROOM_ANSWERED, 4]])
  })

  it("covers every frame that came meanwhile, so quick stepping sends one a second", () => {
    const answer = answerFrames()
    for (let push = 1; push <= 40; push++) {
      answer(push)
      vi.advanceTimersByTime(50)
    }
    expect(sent).toEqual([
      [ROOM_ANSWERED, 20],
      [ROOM_ANSWERED, 40],
    ])
  })

  it("isn't sent for no frame, or twice for the same one", () => {
    const answer = answerFrames()
    answer(undefined)
    answer(4)
    vi.advanceTimersByTime(1000)
    answer(4)
    vi.advanceTimersByTime(5000)
    expect(sent).toEqual([[ROOM_ANSWERED, 4]])
  })
})
