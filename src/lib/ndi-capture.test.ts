import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }))

import { NdiCanvasCapturer } from "./ndi-capture"

class FakeOffscreen {
  width: number
  height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }
  getContext() {
    const { width, height } = this
    return {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(width * height * 4) }),
    }
  }
}

const opts = { outputId: "audience", width: 4, height: 2, fps: 25 }
const source = {} as HTMLCanvasElement

describe("NdiCanvasCapturer", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen)
    vi.stubGlobal("Worker", undefined)
    invoke.mockReset()
    invoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("keeps the feed going on a plain timer when the worker can't load", async () => {
    const workers: { onerror: (() => void) | null; terminate: () => void }[] = []
    vi.stubGlobal(
      "Worker",
      class {
        onerror: (() => void) | null = null
        terminate = vi.fn()
        postMessage = vi.fn()
        constructor() {
          workers.push(this)
        }
      },
    )
    const c = new NdiCanvasCapturer()
    c.start(() => source, opts)
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).not.toHaveBeenCalled()
    workers[0]!.onerror!()
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).toHaveBeenCalledTimes(25)
    c.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(invoke).toHaveBeenCalledTimes(25)
    expect(workers[0]!.onerror).toBeNull()
  })

  it("sends frames at the session rate without requestAnimationFrame", async () => {
    const raf = vi.fn()
    vi.stubGlobal("requestAnimationFrame", raf)
    const c = new NdiCanvasCapturer()
    c.start(() => source, opts)
    for (let i = 0; i < 25; i++) await vi.advanceTimersByTimeAsync(40)
    c.stop()
    expect(raf).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledTimes(25)
    const [cmd, bytes, init] = invoke.mock.calls[0] as [
      string,
      Uint8Array,
      { headers: Record<string, string> },
    ]
    expect(cmd).toBe("push_ndi_frame")
    expect(bytes.byteLength).toBe(4 * 2 * 4)
    expect(init.headers).toEqual({ outputId: "audience", width: "4", height: "2" })
  })

  it("skips ticks while a push is still out", async () => {
    let resolve!: () => void
    invoke.mockReturnValueOnce(new Promise<void>((r) => (resolve = r)))
    const c = new NdiCanvasCapturer()
    c.start(() => source, opts)
    await vi.advanceTimersByTimeAsync(40 * 5)
    expect(invoke).toHaveBeenCalledTimes(1)
    resolve()
    await vi.advanceTimersByTimeAsync(40)
    expect(invoke).toHaveBeenCalledTimes(2)
    c.stop()
  })

  it("sends nothing while there is no source canvas and after stop", async () => {
    const c = new NdiCanvasCapturer()
    let canvas: HTMLCanvasElement | null = null
    c.start(() => canvas, opts)
    await vi.advanceTimersByTimeAsync(200)
    expect(invoke).not.toHaveBeenCalled()
    canvas = source
    await vi.advanceTimersByTimeAsync(40)
    expect(invoke).toHaveBeenCalledTimes(1)
    c.stop()
    expect(c.running).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it("reads a still picture once and sends it again after that", async () => {
    let version = 1
    const c = new NdiCanvasCapturer()
    c.start(() => source, { ...opts, version: () => version })
    await vi.advanceTimersByTimeAsync(40 * 3)
    const cmds = () => invoke.mock.calls.map((call) => call[0] as string)
    expect(cmds()).toEqual(["push_ndi_frame", "repeat_ndi_frame", "repeat_ndi_frame"])
    expect(invoke.mock.calls[1]?.[1]).toEqual({ outputId: "audience" })
    version = 2
    await vi.advanceTimersByTimeAsync(40 * 2)
    expect(cmds().slice(3)).toEqual(["push_ndi_frame", "repeat_ndi_frame"])
    c.stop()
  })

  it("reads the canvas again when Rust has no frame to repeat", async () => {
    const c = new NdiCanvasCapturer()
    c.start(() => source, { ...opts, version: () => 1 })
    await vi.advanceTimersByTimeAsync(40)
    invoke.mockRejectedValueOnce("no NDI frame has been sent yet to send again")
    await vi.advanceTimersByTimeAsync(40 * 2)
    expect(invoke.mock.calls.map((call) => call[0])).toEqual([
      "push_ndi_frame",
      "repeat_ndi_frame",
      "push_ndi_frame",
    ])
    c.stop()
  })

  it.each([
    ["Rust turns the frames down", () => invoke.mockRejectedValue("the frame has the wrong size")],
    [
      "the canvas can't be read",
      () =>
        vi.spyOn(FakeOffscreen.prototype, "getContext").mockReturnValue({
          clearRect: vi.fn(),
          drawImage: vi.fn(),
          getImageData: () => {
            throw new Error("The operation is insecure.")
          },
        }),
    ],
  ])("says once that the feed is stuck when %s for a second", async (_, breakIt) => {
    const onStuck = vi.fn()
    breakIt()
    const c = new NdiCanvasCapturer()
    c.start(() => source, { ...opts, onStuck })
    await vi.advanceTimersByTimeAsync(960)
    expect(onStuck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40)
    expect(onStuck).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(onStuck).toHaveBeenCalledTimes(1)
    c.stop()
  })

  it("starts counting again after a frame gets through", async () => {
    const onStuck = vi.fn()
    const c = new NdiCanvasCapturer()
    c.start(() => source, { ...opts, onStuck })
    invoke.mockRejectedValue("not now")
    await vi.advanceTimersByTimeAsync(40 * 20)
    invoke.mockResolvedValueOnce(undefined)
    await vi.advanceTimersByTimeAsync(40 * 21)
    expect(onStuck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40 * 5)
    expect(onStuck).toHaveBeenCalledTimes(1)
    c.stop()
  })
})
