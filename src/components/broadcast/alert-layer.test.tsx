// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const room = vi.hoisted(() => ({
  held: null as unknown,
  tell: (() => {}) as (sent: { payload: unknown }) => void,
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => Promise.resolve(cmd === "get_alert" ? room.held : null)),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, tell: typeof room.tell) => {
    if (event === "alert-changed") room.tell = tell
    return Promise.resolve(() => {})
  }),
  emit: vi.fn(() => Promise.resolve()),
}))

import { HARK_LOOK, startAlert } from "@/lib/alert"
import { pass } from "@/test/clock"
import { AlertLayer } from "./alert-layer"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  })
  room.held = null
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const cut = { ...HARK_LOOK, enter: "cut" as const }
const alert = (words: string, passMs: number | null = null) =>
  startAlert(words, words, cut, { size: 72, passMs }, Date.now())
const mount = async () => {
  await act(async () => root.render(<AlertLayer />))
  await pass(0)
}
const tell = async (payload: unknown) => {
  await act(async () => room.tell({ payload }))
  await pass(0)
}
const line = () => host.querySelector<HTMLElement>("[data-alert-band] span")

describe("an alert on the room's screen", () => {
  it("shows what the operator sent and takes it off when told", async () => {
    await mount()
    expect(line()).toBeNull()
    await tell(alert("Lunch is ready"))
    expect(line()?.textContent).toBe("Lunch is ready")
    await tell(null)
    await vi.waitFor(() => expect(line()).toBeNull())
  })

  it("takes itself off when its time is up, without the main window", async () => {
    await mount()
    await tell(alert("Lunch is ready"))
    await pass(30_100)
    await vi.waitFor(() => expect(line()).toBeNull())
  })

  it("joins an alert already up, and ignores one whose time is over", async () => {
    room.held = { ...alert("Old"), end: Date.now() - 1 }
    // Before any timer runs, so it is never up for a moment either.
    await act(async () => root.render(<AlertLayer />))
    expect(line()).toBeNull()
    await tell(null)
    act(() => root.unmount())
    room.held = alert("Still up")
    root = createRoot(host)
    await mount()
    expect(line()?.textContent).toBe("Still up")
  })

  it("moves words 30 times a second, and stops the timer when blank or removed", async () => {
    const start = vi.spyOn(globalThis, "setInterval")
    const stop = vi.spyOn(globalThis, "clearInterval")
    await mount()
    await tell(alert("Still"))
    const before = start.mock.calls.filter(([, ms]) => ms === 1000 / 30).length
    expect(before).toBe(0)
    const long = alert("Long words", 20_000)
    await tell(long)
    expect(start.mock.calls.filter(([, ms]) => ms === 1000 / 30)).toHaveLength(1)
    expect(line()!.style.transform).toContain("translateX")
    stop.mockClear()
    await tell({ ...long, hidden: true })
    await vi.waitFor(() => expect(line()).toBeNull())
    expect(stop).toHaveBeenCalled()
    await tell(long)
    expect(line()?.textContent).toBe("Long words")
  })

  it("shows nothing for a message it can't read", async () => {
    await mount()
    await tell({ words: 4 })
    expect(line()).toBeNull()
  })
})
