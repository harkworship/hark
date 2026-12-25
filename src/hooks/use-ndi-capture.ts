import { useEffect, type RefObject } from "react"
import { listen } from "@tauri-apps/api/event"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-status"
import { keepAsking, tellOperator, type ndiDrawing } from "@/lib/screens"

interface NdiSource {
  /** The hidden canvas NDI reads. */
  canvas: RefObject<HTMLCanvasElement | null>
  /** Goes up on every draw, so a still picture is read only once. */
  version: RefObject<number>
  /** Kept in step with the session: true leaves the background out. */
  seeThrough: RefObject<boolean>
  /** Runs what draws the canvas. */
  drawing: ReturnType<typeof ndiDrawing>
  /** Draws the canvas again, for a feed that starts or `seeThrough`. Must be stable. */
  redraw: () => void
}

/**
 * Stream a screen window's hidden canvas to its NDI output while that session
 * is live. The Rust `NdiRuntime` decides that, so this listens for
 * `ndi-config-changed`, then checks once and again on every change, or over
 * and over when it can't listen. Frames
 * keep going when nothing is on screen, so receivers see the clear canvas
 * instead of holding the last picture.
 */
export function useNdiCapture(
  outputId: string,
  { canvas, version, seeThrough, drawing, redraw }: NdiSource,
): void {
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let open = true
    let latest = 0
    /** The size and speed being captured. */
    let session = ""
    let told = false
    let stopAsking = () => {}
    const screen = outputId === NDI_OUTPUT_IDS.stage ? "stage" : "live"
    const onStuck = (e: unknown) => tellOperator({ screen, what: "ndi" }, e)
    /** Say it once until all is well again. */
    const tell = (e: unknown) => {
      if (!told) onStuck(e)
      told = true
    }
    const reconcile = async (tries = 2): Promise<void> => {
      if (!open) return
      const mine = ++latest
      let status
      try {
        status = await getNdiStatus(outputId)
      } catch (e) {
        // A newer check is out, and it is the one that counts.
        if (!open || mine !== latest) return
        if (tries > 1) return reconcile(tries - 1)
        // Not knowing is no reason to cut a feed that is running.
        return tell(e)
      }
      // Asked again since: only the newest answer counts.
      if (!open || mine !== latest) return
      if (!status?.active) {
        capturer.stop()
        drawing.feedStopped()
        told = false
        return
      }
      const { width, height, fps } = status
      const starts = !capturer.running
      if (starts) drawing.feedStarted()
      if (starts || seeThrough.current !== status.seeThrough) {
        seeThrough.current = status.seeThrough
        redraw()
      }
      const wanted = `${width}x${height}@${fps}`
      try {
        if (starts || wanted !== session) {
          capturer.start(() => canvas.current, {
            outputId,
            width,
            height,
            fps,
            version: () => version.current,
            onStuck,
          })
        }
        session = wanted
        told = false
      } catch (e) {
        tell(e)
      }
    }
    const unlisten = listen(NDI_CONFIG_EVENT, () => {
      told = false
      void reconcile()
    })
    unlisten.then(
      () => reconcile(),
      () => {
        if (open) stopAsking = keepAsking(reconcile)
      },
    )
    return () => {
      open = false
      stopAsking()
      capturer.stop()
      void unlisten.then((off) => off()).catch(() => {})
    }
  }, [outputId, canvas, version, seeThrough, drawing, redraw])
}
