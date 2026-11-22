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
    const [cmd, bytes, init] = invoke.mock.calls[0] as [string, Uint8Array, { headers: Record<string, string> }]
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
})
