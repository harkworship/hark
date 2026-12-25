import { invoke } from "@tauri-apps/api/core"

export interface NdiCaptureOptions {
  outputId: string
  /** Target NDI frame size (downscaled from the source canvas). */
  width: number
  height: number
  fps: number
  /**
   * Changes whenever the source canvas is drawn. While it stays the same, the
   * last frame is sent again in Rust, which skips the readback, the transfer
   * and the conversion. Without it every tick reads the canvas.
   */
  version?: () => number
  /** Called when no frame has got through for about a second, once until one does. */
  onStuck?: (error: unknown) => void
}

/** Calls `onTick` at `fps` until stopped. */
interface FrameClock {
  stop(): void
}

/**
 * A worker clock when workers exist, so frames keep coming while the window is
 * hidden. Falls back to a plain timer (tests, or a worker that fails to load).
 */
function startClock(fps: number, onTick: () => void): FrameClock {
  let timer: ReturnType<typeof setInterval> | undefined
  const plain = () => (timer = setInterval(onTick, 1000 / fps))
  let worker: Worker | undefined
  try {
    worker = new Worker(new URL("./ndi-ticker.worker.ts", import.meta.url), { type: "module" })
    worker.onmessage = onTick
    // A worker that can't load reports it here, after the constructor returned.
    worker.onerror = () => {
      if (timer === undefined) plain()
    }
    worker.postMessage({ fps })
  } catch {
    plain()
  }
  return {
    stop: () => {
      if (worker) worker.onerror = null
      worker?.terminate()
      clearInterval(timer)
    },
  }
}

/**
 * Streams a source `<canvas>` to an NDI output. A clock running at the session
 * frame rate downscales the canvas into an `OffscreenCanvas` at the NDI size,
 * then pushes the RGBA bytes to Rust as a raw IPC body, not base64 or JSON.
 * Alpha survives, so a transparent verse canvas streams as a key/fill source.
 *
 * The clock lives in a worker, not `requestAnimationFrame`, because receivers
 * need a steady feed and the screen window is often hidden while NDI is on.
 *
 * A still picture is read once. Later ticks ask Rust to send the same frame
 * again, so receivers keep a steady feed for about the cost of NDI's encode.
 *
 * At most one push is in flight. A tick that lands while the previous push is
 * pending is skipped, so a slow bridge lowers fps instead of queueing frames.
 */
export class NdiCanvasCapturer {
  private clock: FrameClock | null = null
  private scratchCtx: OffscreenCanvasRenderingContext2D | null = null
  private inFlight = false
  private opts: NdiCaptureOptions | null = null
  private getSource: (() => HTMLCanvasElement | null) | null = null
  /** The source version Rust holds as its last frame, or null when none. */
  private sent: number | null = null
  /** How many frames in a row didn't get through. */
  private missed = 0

  /** `getSource` is read each tick so the capturer follows canvas remounts. */
  start(getSource: () => HTMLCanvasElement | null, opts: NdiCaptureOptions): void {
    this.stop()
    this.getSource = getSource
    this.opts = opts
    this.sent = null
    this.missed = 0
    const scratch = new OffscreenCanvas(opts.width, opts.height)
    this.scratchCtx = scratch.getContext("2d", { willReadFrequently: true })
    this.clock = startClock(opts.fps, () => this.tick())
  }

  stop(): void {
    this.clock?.stop()
    this.clock = null
    this.scratchCtx = null
    this.getSource = null
    this.opts = null
  }

  get running(): boolean {
    return this.clock !== null
  }

  /** The next tick tries again, so one frame that didn't get through is nothing to tell. */
  private miss(opts: NdiCaptureOptions, error: unknown): void {
    if (this.opts === opts && ++this.missed === Math.round(opts.fps)) opts.onStuck?.(error)
  }

  private tick(): void {
    const opts = this.opts
    const ctx = this.scratchCtx
    const source = this.getSource?.() ?? null
    if (!opts || !ctx || !source) return
    // Skip this frame if the previous push hasn't resolved.
    if (this.inFlight) return

    const version = opts.version?.()
    if (version !== undefined && version === this.sent) {
      this.inFlight = true
      void invoke("repeat_ndi_frame", { outputId: opts.outputId })
        .catch(() => {
          // Rust has no frame to send again, after a restart. Read it fresh.
          this.sent = null
        })
        .finally(() => {
          this.inFlight = false
        })
      return
    }

    ctx.clearRect(0, 0, opts.width, opts.height)
    try {
      ctx.drawImage(source, 0, 0, opts.width, opts.height)
    } catch {
      return // source canvas not drawable yet
    }
    let image: ImageData
    try {
      image = ctx.getImageData(0, 0, opts.width, opts.height)
    } catch (e) {
      return this.miss(opts, e)
    }
    // image.data (Uint8ClampedArray, RGBA) shares the buffer; view it as bytes.
    const bytes = new Uint8Array(image.data.buffer)

    this.inFlight = true
    this.sent = null
    void invoke("push_ndi_frame", bytes, {
      headers: {
        outputId: opts.outputId,
        width: String(opts.width),
        height: String(opts.height),
      },
    })
      .then(() => {
        // Only after this frame is the one Rust holds; a stop or restart
        // in the meantime has cleared the options.
        if (this.opts !== opts) return
        this.sent = version ?? null
        this.missed = 0
      })
      .catch((e: unknown) => this.miss(opts, e))
      .finally(() => {
        this.inFlight = false
      })
  }
}
