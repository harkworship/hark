// @vitest-environment jsdom
import { act, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { NdiStatus } from "@/lib/ndi-status"

const capture = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    start = capture.start
    stop = capture.stop
  },
}))

type Ask = { answer: (status: NdiStatus | null) => void; fail: (e: unknown) => void }
const asks = vi.hoisted(() => [] as unknown[]) as Ask[]
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise((answer, fail) => asks.push({ answer, fail })),
}))
let configChanged: () => void = () => {}
vi.mock("@tauri-apps/api/event", () => ({
  listen: (_event: string, handler: () => void) => {
    configChanged = handler
    return Promise.resolve(() => {})
  },
}))

import { useNdiCapture } from "./use-ndi-capture"

const ON: NdiStatus = { active: true, width: 1280, height: 720, fps: 30, seeThrough: false }
const redraw = vi.fn()

function Screen() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const version = useRef(0)
  const seeThrough = useRef(false)
  useNdiCapture("hark-audience", { canvas, version, seeThrough, redraw })
  return <canvas ref={canvas} />
}

let root: Root
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  asks.length = 0
  vi.clearAllMocks()
  root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Screen />))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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

it("keeps a running feed when a check fails", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})
  await act(async () => asks[0].answer(ON))
  configChanged()
  await act(async () => asks[1].fail("no answer"))
  expect(capture.stop).not.toHaveBeenCalled()
  expect(logged).toHaveBeenCalled()
})

it("starts nothing once the window has closed", async () => {
  act(() => root.unmount())
  configChanged()
  await act(async () => asks.forEach((ask) => ask.answer(ON)))
  expect(capture.start).not.toHaveBeenCalled()
  root = createRoot(document.createElement("div"))
})
