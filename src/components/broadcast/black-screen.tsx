import { useRef, useState } from "react"
import { useNdiCapture } from "@/hooks/use-ndi-capture"
import { NDI_OUTPUT_IDS } from "@/lib/ndi-status"
import { ndiDrawing, type Screen } from "@/lib/screens"

const nothing = () => {}

/**
 * What a screen shows when its view can't draw, as the room must never see an
 * error. The stream gets a clear picture, or it would hold the last one.
 */
export function BlackScreen({ screen }: { screen: Screen }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const version = useRef(0)
  const seeThrough = useRef(false)
  const [drawing] = useState(() => ndiDrawing(screen))
  const outputId = NDI_OUTPUT_IDS[screen === "live" ? "audience" : "stage"]
  useNdiCapture(outputId, { canvas, version, seeThrough, drawing, redraw: nothing })
  return (
    <div className="fixed inset-0 bg-black">
      <canvas ref={canvas} aria-hidden />
    </div>
  )
}
