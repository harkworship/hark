import { useEffect, type RefObject } from "react"
import { listen } from "@tauri-apps/api/event"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT, NDI_OUTPUT_IDS } from "@/lib/ndi-status"
import { keepAsking, tellOperator } from "@/lib/screens"

interface NdiSource {
  /** The hidden canvas NDI reads. */
  canvas: RefObject<HTMLCanvasElement | null>
  /** Goes up on every draw, so a still picture is read only once. */
  version: RefObject<number>
  /** Kept in step with the session: true leaves the background out. */
  seeThrough: RefObject<boolean>
  /** Draws the canvas again after `seeThrough` changes. Must be stable. */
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
  { canvas, version, seeThrough, redraw }: NdiSource,
): void {
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let open = true
    let latest = 0
    let stopAsking = () => {}
    const reconcile = async (tries = 2): Promise<void> => {
      if (!open) return
      const mine = ++latest
      let status
      try {
        status = await getNdiStatus(outputId)
      } catch (e) {
        // A newer check is out, and it is the one that counts.
        if (mine !== latest) return
        if (tries > 1) return reconcile(tries - 1)
        // Not knowing is no reason to cut a feed that is running. The main
        // window says so only while the feed is in use, so tell it every time.
        const screen = outputId === NDI_OUTPUT_IDS.stage ? "stage" : "live"
        return tellOperator({ screen, what: "ndi" }, e)
      }
      // Asked again since: only the newest answer counts.
      if (!open || mine !== latest) return
      if (!status?.active) {
        capturer.stop()
        return
      }
      if (seeThrough.current !== status.seeThrough) {
        seeThrough.current = status.seeThrough
        redraw()
      }
      capturer.start(() => canvas.current, {
        outputId,
        width: status.width,
        height: status.height,
        fps: status.fps,
        version: () => version.current,
      })
    }
    const unlisten = listen(NDI_CONFIG_EVENT, () => void reconcile())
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
  }, [outputId, canvas, version, seeThrough, redraw])
}
