import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {})),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { emit } from "@tauri-apps/api/event"
import { IDENTIFY_EVENT } from "@/lib/identify-event"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import { IDENTIFY_MS, identifyScreens, planIdentify, useIdentify } from "./identify"

const plan = (mainOpen: boolean, stageOpen: boolean, roomHasPicture: boolean) =>
  planIdentify({ mainOpen, stageOpen, roomHasPicture })

describe("planIdentify", () => {
  it("numbers both open screens", () => {
    expect(plan(true, true, false).payload).toEqual({ live: 1, stage: 2, ms: IDENTIFY_MS })
  })
  it("numbers Main alone", () => {
    expect(plan(true, false, false).payload).toEqual({ live: 1, stage: null, ms: IDENTIFY_MS })
  })
  it("numbers the stage alone", () => {
    const p = plan(false, true, false)
    expect(p.payload).toEqual({ live: null, stage: 2, ms: IDENTIFY_MS })
    expect(p.detail).toBe("The main screen is off.")
  })
  it("leaves Main alone while something reaches the room", () => {
    const p = plan(true, true, true)
    expect(p.payload).toEqual({ live: null, stage: 2, ms: IDENTIFY_MS })
    expect(p.detail).toContain("Press Blank first")
  })
  it("sends nothing when Main is on air and the stage is off", () => {
    const p = plan(true, false, true)
    expect(p.payload).toBeNull()
    expect(p.title).toBe("Main is on air, so Hark left it alone")
  })
  it("sends nothing when no screen is open", () => {
    const p = plan(false, false, false)
    expect(p.payload).toBeNull()
    expect(p.title).toBe("Turn a screen on first")
  })
})

describe("identifyScreens", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(emit).mockClear()
    island.reset()
    useOutputStore.setState({ outputOpen: true, stageOpen: true })
    useBroadcastStore.setState({ program: null, programMedia: null, programSlide: null })
  })
  afterEach(() => {
    vi.useRealTimers()
    useIdentify.setState({ left: 0 })
  })

  it("emits once and counts down while the numbers show", async () => {
    await identifyScreens()
    expect(emit).toHaveBeenCalledWith(IDENTIFY_EVENT, { live: 1, stage: 2, ms: IDENTIFY_MS })
    expect(useIdentify.getState().left).toBe(5)
    vi.advanceTimersByTime(2000)
    expect(useIdentify.getState().left).toBe(3)
    vi.advanceTimersByTime(3000)
    expect(useIdentify.getState().left).toBe(0)
  })

  it("restarts the count when pressed again", async () => {
    await identifyScreens()
    vi.advanceTimersByTime(3000)
    await identifyScreens()
    expect(useIdentify.getState().left).toBe(5)
    expect(emit).toHaveBeenCalledTimes(2)
  })

  it("emits nothing when no screen is open", async () => {
    useOutputStore.setState({ outputOpen: false, stageOpen: false })
    await identifyScreens()
    expect(emit).not.toHaveBeenCalled()
    expect(useIdentify.getState().left).toBe(0)
    expect(island.get().notice?.title).toBe("Turn a screen on first")
  })

  it("says so when the numbers could not be sent", async () => {
    vi.mocked(emit).mockRejectedValueOnce(new Error("no window"))
    await identifyScreens()
    expect(useIdentify.getState().left).toBe(0)
    expect(island.get().errors[0]?.title).toBe("Hark couldn't number the screens")
  })
})
