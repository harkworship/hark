import { useRef, useEffect, useState, useCallback, memo } from "react"
import { useReducedMotion } from "motion/react"
import { animate } from "motion"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { ensureThemeFonts } from "@/lib/theme-fonts"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import type { BroadcastTheme, VerseRenderData } from "@/types"
import { cn } from "@/lib/utils"

interface CanvasVerseProps {
  theme: BroadcastTheme
  verse: VerseRenderData | null
  className?: string
  /** Split rendering so the background can transition ahead of the text. */
  layer?: "all" | "background" | "foreground"
  /** Seconds after the frame transition before the text reveal starts. */
  revealDelaySeconds?: number
  /** Play the theme's video background. NDI never sends it, so its picture turns it off. */
  video?: boolean
}

export const CanvasVerse = memo(function CanvasVerse({
  theme,
  verse,
  className,
  layer = "all",
  revealDelaySeconds = 0,
  video = true,
}: CanvasVerseProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const [containerWidth, setContainerWidth] = useState(0)
  const reduceMotion = useReducedMotion()
  // Only the foreground layer reveals text line by line. The Program monitor uses it.
  const revealActive =
    layer === "foreground" &&
    !reduceMotion &&
    !!verse &&
    (theme.textReveal?.unit ?? "none") !== "none"
  const progressRef = useRef(1)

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

  // Preload background and overlay images so the renderer finds them in the
  // cache, and paint again once the theme's web fonts load. One that comes in
  // after the theme or verse has changed must not paint the old one back.
  useEffect(() => {
    let alive = true
    const repaint = () => {
      if (alive) draw()
    }
    ensureThemeImages(theme, imageCacheRef.current, repaint)
    ensureThemeFonts(theme, repaint)
    return () => {
      alive = false
    }
  }, [theme, draw])

  // Redraw when the theme, verse or container size changes. During a text
  // reveal, a motion tween drives the progress instead of a single paint.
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
      {/* Play the video background only while text is on screen, so a cleared
          stage goes black instead of showing a looping video. */}
      {verse && video && layer !== "foreground" && (
        <ThemeVideoBackground theme={theme} className="absolute inset-0" />
      )}
      <canvas ref={canvasRef} className="relative w-full" />
    </div>
  )
})
