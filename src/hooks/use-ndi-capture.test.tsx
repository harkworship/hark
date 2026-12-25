// @vitest-environment jsdom
import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { NdiStatus } from "@/lib/ndi-status"

const capture = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    running = false
    start = (...args: unknown[]) => {
      capture.start(...args)
      this.running = true
    }
    stop = () => {
      capture.stop()
      this.running = false
    }
  },
}))

type Ask = { answer: (status: NdiStatus | null) => void; fail: (e: unknown) => void }
const asks = vi.hoisted(() => [] as unknown[]) as Ask[]
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise((answer, fail) => asks.push({ answer, fail })),
}))
let configChanged: () => void = () => {}
const events = vi.hoisted(() => ({
  emit: vi.fn(() => Promise.resolve()),
  /** Holds back the answer to `listen`, or refuses it. */
  listening: null as Promise<() => void> | null,
}))
vi.mock("@tauri-apps/api/event", () => ({
  emit: events.emit,
  listen: (_event: string, handler: () => void) => {
    configChanged = handler
    return events.listening ?? Promise.resolve(() => {})
  },
}))

import { ASK_MS, ndiDrawing } from "@/lib/screens"
import { useNdiCapture } from "./use-ndi-capture"

const ON: NdiStatus = { active: true, width: 1280, height: 720, fps: 30, seeThrough: false }
const redraw = vi.fn()
let drawing = ndiDrawing("live")

function Screen() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const version = useRef(0)
  const seeThrough = useRef(false)
  useNdiCapture("hark-audience", { canvas, version, seeThrough, drawing, redraw })
  return <canvas ref={canvas} />
}

let root: Root
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  asks.length = 0
  events.listening = null
  drawing = ndiDrawing("live")
  redraw.mockReset()
  vi.clearAllMocks()
  root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Screen />))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it("captures at the session's size once it is live, and stops with it", async () => {
  await act(async () => asks[0].answer({ ...ON, seeThrough: true }))
  expect(capture.start).toHaveBeenCalledWith(
    expect.any(Function),
    expect.objectContaining({ outputId: "hark-audience", width: 1280, height: 720, fps: 30 }),
  )
  expect(redraw).toHaveBeenCalledTimes(1)

  configChanged()
  await act(async () => asks[1].answer(null))
  expect(capture.stop).toHaveBeenCalledTimes(1)
})

it("goes by the newest answer when an older one comes in after it", async () => {
  configChanged()
  await act(async () => asks[1].answer(ON))
  await act(async () => asks[0].answer(null))
  expect(capture.start).toHaveBeenCalledTimes(1)
  expect(capture.stop).not.toHaveBeenCalled()
})

it("keeps a running feed when a check fails twice, and tells the main window once", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  await act(async () => asks[0].answer(ON))
  configChanged()
  await act(async () => asks[1].fail("no answer"))
  expect(events.emit).not.toHaveBeenCalled()
  await act(async () => asks[2].fail("still no answer"))
  expect(asks).toHaveLength(3)
  expect(capture.stop).not.toHaveBeenCalled()
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "ndi" }]])
})

it("leaves a running capture alone until the session's size or speed changes", async () => {
  await act(async () => asks[0].answer(ON))
  configChanged()
  await act(async () => asks[1].answer({ ...ON, seeThrough: true }))
  expect(capture.start).toHaveBeenCalledTimes(1)
  expect(redraw).toHaveBeenCalledTimes(2)
  configChanged()
  await act(async () => asks[2].answer({ ...ON, seeThrough: true, fps: 60 }))
  expect(capture.start).toHaveBeenCalledTimes(2)
  expect(redraw).toHaveBeenCalledTimes(2)
})

it("says a picture can't be drawn when the feed starts, as nobody heard while it was off", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const broken = () => {
    throw new Error("bad theme")
  }
  redraw.mockImplementation(() => drawing.run(broken))
  redraw()
  redraw()
  expect(events.emit).toHaveBeenCalledTimes(1)
  await act(async () => asks[0].answer(ON))
  expect(events.emit).toHaveBeenCalledTimes(2)
})

it("tells the main window when the capture can't start", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  capture.start.mockImplementationOnce(() => {
    throw new Error("no canvas")
  })
  await act(async () => asks[0].answer(ON))
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "ndi" }]])
})

it("starts the feed when a failed check works the second time", async () => {
  await act(async () => asks[0].fail("no answer"))
  await act(async () => asks[1].answer(ON))
  expect(capture.start).toHaveBeenCalledTimes(1)
  expect(events.emit).not.toHaveBeenCalled()
})

it("leaves a failed check alone once a newer one is out", async () => {
  configChanged()
  await act(async () => asks[0].fail("no answer"))
  expect(asks).toHaveLength(2)
  await act(async () => asks[1].answer(ON))
  expect(capture.start).toHaveBeenCalledTimes(1)
})

it("checks only once it is listening, so no change falls in between", async () => {
  act(() => root.unmount())
  asks.length = 0
  let ready: (off: () => void) => void = () => {}
  events.listening = new Promise((r) => (ready = r))
  root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Screen />))
  expect(asks).toHaveLength(0)
  await act(async () => ready(() => {}))
  expect(asks).toHaveLength(1)
})

it("asks every second when it can't listen, so a feed turned on later still starts", async () => {
  vi.useFakeTimers()
  act(() => root.unmount())
  asks.length = 0
  events.listening = Promise.reject("no event bus")
  root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Screen />))
  await act(async () => asks[0].answer(null))
  expect(capture.start).not.toHaveBeenCalled()
  await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
  await act(async () => asks[1].answer(ON))
  expect(capture.start).toHaveBeenCalledTimes(1)
  expect(events.emit).not.toHaveBeenCalled()

  // A check that keeps failing is said once, not every second.
  vi.spyOn(console, "error").mockImplementation(() => {})
  for (let n = 0; n < 3; n++) {
    await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
    await act(async () => asks.at(-1)!.fail("no answer"))
    await act(async () => asks.at(-1)!.fail("no answer"))
  }
  expect(events.emit).toHaveBeenCalledTimes(1)

  // Once a check works, the next that fails is news again.
  await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
  await act(async () => asks.at(-1)!.answer(ON))
  await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
  await act(async () => asks.at(-1)!.fail("no answer"))
  await act(async () => asks.at(-1)!.fail("no answer"))
  expect(events.emit).toHaveBeenCalledTimes(2)
  const asked = asks.length

  act(() => root.unmount())
  await act(async () => vi.advanceTimersByTimeAsync(ASK_MS * 3))
  expect(asks).toHaveLength(asked)
  root = createRoot(document.createElement("div"))
})

it("tells the main window when no picture gets through to the feed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  await act(async () => asks[0].answer(ON))
  const [, { onStuck }] = capture.start.mock.calls[0]
  onStuck(new Error("can't read the canvas"))
  expect(events.emit.mock.calls).toEqual([["screen-trouble", { screen: "live", what: "ndi" }]])
})

it("says nothing about a check that fails after the view has gone", async () => {
  await act(async () => asks[0].fail("no answer"))
  act(() => root.unmount())
  await act(async () => asks[1].fail("no answer"))
  expect(events.emit).not.toHaveBeenCalled()
  root = createRoot(document.createElement("div"))
})

it("starts nothing once the window has closed", async () => {
  act(() => root.unmount())
  configChanged()
  await act(async () => asks.forEach((ask) => ask.answer(ON)))
  expect(capture.start).not.toHaveBeenCalled()
  root = createRoot(document.createElement("div"))
})
