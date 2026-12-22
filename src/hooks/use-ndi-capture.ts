import { useEffect, type RefObject } from "react"
import { listen } from "@tauri-apps/api/event"
import { NdiCanvasCapturer } from "@/lib/ndi-capture"
import { getNdiStatus, NDI_CONFIG_EVENT } from "@/lib/ndi-status"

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
 * is live. The Rust `NdiRuntime` decides that, so this checks on mount and on
 * every `ndi-config-changed`. Frames keep going when nothing is on screen, so
 * receivers see the clear canvas instead of holding the last picture.
 */
export function useNdiCapture(
  outputId: string,
  { canvas, version, seeThrough, redraw }: NdiSource,
): void {
  useEffect(() => {
    const capturer = new NdiCanvasCapturer()
    let open = true
    let latest = 0
    const reconcile = async () => {
      const mine = ++latest
      let status
      try {
        status = await getNdiStatus(outputId)
      } catch (e) {
        // Not knowing is no reason to cut a feed that is running.
        console.error(`[ndi] could not check ${outputId}`, e)
        return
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
    void reconcile()
    const unlisten = listen(NDI_CONFIG_EVENT, () => void reconcile())
    return () => {
      open = false
      capturer.stop()
      void unlisten.then((off) => off())
    }
  }, [outputId, canvas, version, seeThrough, redraw])
}
