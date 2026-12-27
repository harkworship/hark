import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const backend = vi.hoisted(() => ({
  alert: null as Record<string, unknown> | null,
  sent: [] as (Record<string, unknown> | null)[],
  refuse: false,
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: { alert: Record<string, unknown> | null }) => {
    if (cmd === "get_alert") return Promise.resolve(backend.alert)
    if (cmd === "set_alert") {
      if (backend.refuse) return Promise.reject(new Error("no window"))
      backend.alert = args!.alert
      backend.sent.push(args!.alert)
    }
    return Promise.resolve(null)
  }),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { HARK_LOOK, startAlert } from "@/lib/alert"
import { useAlerts } from "@/stores/alert-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { alertBlocked, removeAlert, roomAspect, showAlert, startAlerts } from "./alert"
import { island } from "./island"

const settle = () => vi.advanceTimersByTimeAsync(0)
const up = () => useAlerts.getState().up
const said = () => JSON.stringify(island.get())
let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  backend.alert = null
  backend.sent = []
  backend.refuse = false
  island.reset()
  useAlerts.setState(useAlerts.getInitialState(), true)
  useBroadcastStore.setState(useBroadcastStore.getInitialState(), true)
  useOutputStore.setState({ ...useOutputStore.getInitialState(), outputOpen: true }, true)
  stop = startAlerts()
  await settle()
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe("an alert and the room", () => {
  it("goes up with the words tidied, and leaves by itself", async () => {
    await showAlert("  Car 21 \n is blocking the gate", HARK_LOOK)
    expect(backend.alert).toMatchObject({ words: "Car 21 is blocking the gate", hidden: false })
    expect(up()?.id).toBe(backend.alert!.id)
    await vi.advanceTimersByTimeAsync(29_900)
    expect(up()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(up()).toBeNull()
    expect(backend.alert).toBeNull()
  })

  it("stays up until removed when nothing ends it", async () => {
    await showAlert("Lunch is ready", { ...HARK_LOOK, leaves: 0 })
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000)
    expect(up()).not.toBeNull()
    removeAlert()
    await settle()
    expect(backend.alert).toBeNull()
  })

  it("puts new words in place of the old ones, with their own full time", async () => {
    await showAlert("One", HARK_LOOK)
    await vi.advanceTimersByTimeAsync(20_000)
    await showAlert("Two", HARK_LOOK)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(up()?.words).toBe("Two")
    await vi.advanceTimersByTimeAsync(10_100)
    expect(up()).toBeNull()
  })

  it("never sends anything while the screen is blank or off, or with no words", async () => {
    useBroadcastStore.setState({ holdAutomatic: true })
    expect(alertBlocked()).toBe("blank")
    await showAlert("Hi", HARK_LOOK)
    useBroadcastStore.setState({ holdAutomatic: false })
    useOutputStore.setState({ outputOpen: false })
    expect(alertBlocked()).toBe("off")
    await showAlert("Hi", HARK_LOOK)
    useOutputStore.setState({ outputOpen: true })
    await showAlert("   ", HARK_LOOK)
    expect(backend.sent).toEqual([])
    expect(up()).toBeNull()
  })

  it("hides behind Blank, keeps its time running, and comes back", async () => {
    await showAlert("Lunch is ready", HARK_LOOK)
    useBroadcastStore.getState().toggleBlack()
    await settle()
    expect(backend.alert).toMatchObject({ hidden: true })
    await vi.advanceTimersByTimeAsync(10_000)
    useBroadcastStore.getState().toggleBlack()
    await settle()
    expect(backend.alert).toMatchObject({ hidden: false, words: "Lunch is ready" })
    await vi.advanceTimersByTimeAsync(20_100)
    expect(up()).toBeNull()
  })

  it("does not come back after Blank when its time ran out behind it", async () => {
    await showAlert("Lunch is ready", HARK_LOOK)
    useBroadcastStore.getState().toggleBlack()
    await vi.advanceTimersByTimeAsync(31_000)
    useBroadcastStore.getState().toggleBlack()
    await settle()
    expect(backend.alert).toBeNull()
  })

  it("says so when it did not go up, and claims nothing is on air", async () => {
    backend.refuse = true
    await showAlert("Hi", HARK_LOOK)
    expect(up()).toBeNull()
    expect(said()).toContain("The alert didn't go up")
  })

  it("keeps the first alert when the one after it did not go up", async () => {
    await showAlert("One", HARK_LOOK)
    backend.refuse = true
    await showAlert("Two", HARK_LOOK)
    expect(up()?.words).toBe("One")
  })

  it("still counts as up when it could not be taken off", async () => {
    await showAlert("Hi", HARK_LOOK)
    backend.refuse = true
    removeAlert()
    await settle()
    expect(up()?.words).toBe("Hi")
    expect(said()).toContain("The alert is still on the screen")
    backend.refuse = false
    removeAlert()
    await settle()
    expect(backend.alert).toBeNull()
    expect(said()).not.toContain("The alert is still on the screen")
  })

  it("removes in the order it was asked, even straight after a show", async () => {
    const showing = showAlert("Hi", HARK_LOOK)
    await settle()
    removeAlert()
    await showing
    await settle()
    expect(backend.sent.at(-1)).toBeNull()
    expect(up()).toBeNull()
  })

  it("takes back an alert that was up when this window loaded again", async () => {
    stop()
    backend.alert = {
      ...startAlert("old", "Hi", HARK_LOOK, { size: 72, passMs: null }, Date.now() - 20_000),
    }
    stop = startAlerts()
    await settle()
    expect(up()?.id).toBe("old")
    await vi.advanceTimersByTimeAsync(10_100)
    expect(backend.alert).toBeNull()
  })

  it("measures against the screen the room has", () => {
    expect(roomAspect()).toBeCloseTo(16 / 9)
    const display = { name: "Old", position: { x: 0, y: 0 }, size: { width: 1024, height: 768 } }
    expect(roomAspect(display as never)).toBeCloseTo(4 / 3)
  })
})
