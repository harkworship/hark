import { useCallback } from "react"
import { useBroadcastStore } from "@/stores"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import { useThemeUi } from "../studio-ui"
import { keepDrawn } from "./draw"

/** The canvas. Its ref callback owns the store subscriptions that redraw it. */
export function StageCanvas({ k, width, height }: { k: number; width: number; height: number }) {
  const ref = useCallback(
    (canvas: HTMLCanvasElement | null) => keepDrawn(canvas, k, width, height),
    [k, width, height],
  )
  return (
    <canvas
      ref={ref}
      data-testid="theme-stage-canvas"
      aria-hidden
      className="absolute inset-0"
      style={{ width, height }}
    />
  )
}

/** The video behind the canvas, for a video background. */
export function StageVideo() {
  const theme = useThemeUi((s) => s.hover?.theme ?? s.trial?.theme) ?? null
  // Only a video draft: a drag changes the draft on each move.
  const draftTheme = useBroadcastStore((s) =>
    s.draftTheme?.background.type === "video" ? s.draftTheme : null,
  )
  const t = theme ?? draftTheme
  if (!t || t.background.type !== "video") return null
  return <ThemeVideoBackground theme={t} className="absolute inset-0" />
}
