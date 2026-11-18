import { invoke } from "@tauri-apps/api/core"

export interface NdiCaptureOptions {
  outputId: string
  /** Target NDI frame size (downscaled from the source canvas). */
  width: number
  height: number
  fps: number
}

/**
 * Streams a source `<canvas>` to an NDI output. A `requestAnimationFrame` loop
 * throttled to `fps` downscales the canvas into an `OffscreenCanvas` at the NDI
 * resolution, then pushes the RGBA bytes to Rust as a **raw** IPC body (not
 * base64/JSON). Alpha is preserved, so a transparent verse canvas streams as a
 * proper key/fill source.
 *
 * Backpressure: at most one push is in flight; frames are dropped while the
 * previous push is unresolved, so a slow bridge degrades fps instead of
 * blocking the UI thread (mirrors the backend's drop-on-busy discipline).
 */
export class NdiCanvasCapturer {
  private rafId: number | null = null
  private scratchCtx: OffscreenCanvasRenderingContext2D | null = null
  private inFlight = false
  private lastSent = 0
  private opts: NdiCaptureOptions | null = null
  private getSource: (() => HTMLCanvasElement | null) | null = null

  /** `getSource` is read each tick so the capturer follows canvas remounts
   *  (the verse canvas unmounts while a slide/media is live). */
  start(getSource: () => HTMLCanvasElement | null, opts: NdiCaptureOptions): void {
    this.stop()
    this.getSource = getSource
    this.opts = opts
    const scratch = new OffscreenCanvas(opts.width, opts.height)
    this.scratchCtx = scratch.getContext("2d", { willReadFrequently: true })
    this.lastSent = 0
    const loop = (now: number) => {
      this.rafId = requestAnimationFrame(loop)
      this.tick(now)
    }
    this.rafId = requestAnimationFrame(loop)
  }

  stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.scratchCtx = null
    this.getSource = null
    this.opts = null
  }

  get running(): boolean {
    return this.rafId !== null
  }

  private tick(now: number): void {
    const opts = this.opts
    const ctx = this.scratchCtx
    const source = this.getSource?.() ?? null
    if (!opts || !ctx || !source) return

    // Throttle to the session fps.
    if (now - this.lastSent < 1000 / opts.fps) return
    // Drop this frame if the previous push hasn't resolved.
    if (this.inFlight) return
    this.lastSent = now

    ctx.clearRect(0, 0, opts.width, opts.height)
    try {
      ctx.drawImage(source, 0, 0, opts.width, opts.height)
    } catch {
      return // source canvas not drawable yet
    }
    const image = ctx.getImageData(0, 0, opts.width, opts.height)
    // image.data (Uint8ClampedArray, RGBA) shares the buffer; view it as bytes.
    const bytes = new Uint8Array(image.data.buffer)

    this.inFlight = true
    void invoke("push_ndi_frame", bytes, {
      headers: {
        outputId: opts.outputId,
        width: String(opts.width),
        height: String(opts.height),
      },
    })
      .catch(() => {
        /* a dropped/failed frame is non-fatal; the next tick retries */
      })
      .finally(() => {
        this.inFlight = false
      })
  }
}

/** Pixel dimensions for an NdiResolution. */
export function ndiDimensions(resolution: string): { width: number; height: number } {
  switch (resolution) {
    case "r1080p":
      return { width: 1920, height: 1080 }
    case "r4k":
      return { width: 3840, height: 2160 }
    case "r720p":
    default:
      return { width: 1280, height: 720 }
  }
}

/** Numeric fps for an NdiFrameRate. */
export function ndiFps(frameRate: string): number {
  switch (frameRate) {
    case "fps24":
      return 24
    case "fps60":
      return 60
    case "fps30":
    default:
      return 30
  }
}
