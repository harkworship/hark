import { beforeEach, describe, expect, it, vi } from "vitest"
import { reportListenFailures } from "@/engine/tauri"
import { followState, isOwnName } from "./screens"

const order: string[] = []
let fire: (payload: string) => void = () => {}
let listenFails = false
let answer: (value: string | null) => void = () => {}
let refuse: (error: unknown) => void = () => {}

vi.mock("@tauri-apps/api/event", () => ({
  listen: (_event: string, handler: (e: { payload: string }) => void) => {
    order.push("listen")
    fire = (payload) => handler({ payload })
    if (listenFails) return Promise.reject("no event bus")
    return Promise.resolve(() => order.push("unlisten"))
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
})

describe("followState", () => {
  it("reports a listener that fails to register", async () => {
    listenFails = true
    const failed = vi.fn()
    reportListenFailures(failed, () => followState<string>("changed", "get", vi.fn()))
    await settle()

    expect(failed).toHaveBeenCalledWith(new Error("Could not listen for changed: no event bus"))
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
