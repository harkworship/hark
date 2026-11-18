import { useRef, useEffect, useState, useCallback, memo } from "react"
import { useReducedMotion } from "motion/react"
import { animate } from "motion"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import { cn } from "@/lib/utils"

interface CanvasVerseProps {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  className?: string
  /** Split rendering so the background can transition ahead of the text. */
  layer?: "all" | "background" | "foreground"
  /** Seconds before a text reveal starts (after the frame transition). */
  revealDelaySeconds?: number
}

export const CanvasVerse = memo(function CanvasVerse({
  theme,
  verse,
  className,
  layer = "all",
  revealDelaySeconds = 0,
}: CanvasVerseProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const [containerWidth, setContainerWidth] = useState(0)
  const reduceMotion = useReducedMotion()
  // Line-by-line text reveal (foreground layer only — the Program monitor mirror).
  const revealActive =
    layer === "foreground" &&
    !reduceMotion &&
    !!verse &&
    (theme.textReveal?.unit ?? "none") !== "none"
  const progressRef = useRef(1)

  // Measure container width with ResizeObserver
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      if (w > 0) setContainerWidth(w)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || containerWidth === 0) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const aspectRatio = theme.resolution.width / theme.resolution.height
    const displayW = containerWidth
    const displayH = displayW / aspectRatio

    canvas.width = displayW * dpr
    canvas.height = displayH * dpr
    canvas.style.width = `${displayW}px`
    canvas.style.height = `${displayH}px`

    ctx.scale(dpr, dpr)
    const scale = displayW / theme.resolution.width
    renderVerse(ctx, theme, verse, {
      scale,
      imageCache: imageCacheRef.current,
      layer,
      reveal: revealActive ? { progress: progressRef.current } : undefined,
    })
  }, [theme, verse, containerWidth, layer, revealActive])

  // Preload background + overlay images so the renderer can find them in the cache.
  useEffect(() => {
    ensureThemeImages(theme, imageCacheRef.current, draw)
  }, [theme, draw])

  // Redraw whenever theme, verse, or container size changes; with an active
  // text reveal, drive progress with a motion tween instead of a single paint.
  useEffect(() => {
    if (!revealActive) {
      progressRef.current = 1
      draw()
      return
    }
    progressRef.current = 0
    draw()
    const controls = animate(0, 1, {
      duration: (theme.textReveal?.durationMs ?? 1200) / 1000,
      ease: "linear",
      delay: revealDelaySeconds,
      onUpdate: (p) => {
        progressRef.current = p
        draw()
      },
    })
    return () => controls.stop()
  }, [draw, theme, revealActive, revealDelaySeconds])

  return (
    <div ref={containerRef} className={cn("relative w-full overflow-hidden rounded-md", className)}>
      {/* Only play the motion background when there's text on screen (so a cleared
          stage stays black, not a lone looping video). */}
      {verse && layer !== "foreground" && (
        <ThemeVideoBackground theme={theme} className="absolute inset-0" />
      )}
      <canvas ref={canvasRef} className="relative w-full" />
    </div>
  )
})
