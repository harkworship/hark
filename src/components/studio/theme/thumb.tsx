/**
 * Small true renders for tiles: a whole theme through the output's renderer,
 * and an effect drawn with the output's text code.
 */
import { useCallback } from "react"
import type { BroadcastTheme, ThemeTextEffect, VerseRenderData } from "@/types/broadcast"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { drawLinePlate, drawStyledText, effectStyle } from "@/lib/text-effects"
import { loadThemeFonts, themeFaces } from "@/lib/theme-fonts"

/** Images for every tile, shared so each picture loads once. */
const tileImages = new Map<string, HTMLImageElement>()

function sizeCanvas(canvas: HTMLCanvasElement, w: number, h: number) {
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  const ctx = canvas.getContext("2d")
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  return ctx
}

/**
 * A theme drawn at tile size, the way the output draws it. `over` draws a
 * second slide's words on top, without its background.
 */
export function ThemeThumb({
  theme,
  verse,
  width,
  over,
  className,
}: {
  theme: BroadcastTheme
  verse: VerseRenderData
  width: number
  over?: { theme: BroadcastTheme; verse: VerseRenderData }
  className?: string
}) {
  const height = Math.round((width * theme.resolution.height) / theme.resolution.width)
  const ref = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return
      let alive = true
      const draw = () => {
        if (!alive) return
        const ctx = sizeCanvas(canvas, width, height)
        if (!ctx) return
        // A video can't play in a tile, so its frame shows as a dark card.
        if (theme.background.type === "video") {
          ctx.fillStyle = "#101114"
          ctx.fillRect(0, 0, width, height)
        }
        const scale = width / theme.resolution.width
        renderVerse(ctx, theme, verse, { scale, imageCache: tileImages })
        if (over)
          renderVerse(ctx, over.theme, over.verse, {
            scale,
            imageCache: tileImages,
            layer: "foreground",
          })
      }
      ensureThemeImages(theme, tileImages, draw)
      draw()
      void Promise.all([loadThemeFonts(theme), over && loadThemeFonts(over.theme)]).then(draw)
      return () => {
        alive = false
      }
    },
    [theme, verse, width, height, over],
  )
  return (
    <canvas
      ref={ref}
      aria-hidden
      className={className}
      style={{ width, height, display: "block" }}
    />
  )
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/**
 * A slide drawn with whatever theme `current` gives, kept up to date by
 * `subscribe`. It redraws on the next frame after a change, without a React
 * render, so a slider drag doesn't re-render the page strip. With `depsOf`,
 * it redraws only when something the slide draws changed. Pass a function
 * that stays the same between renders.
 */
export function LiveThumb({
  verse,
  width,
  current,
  subscribe,
  depsOf,
}: {
  verse: VerseRenderData
  width: number
  current: () => BroadcastTheme | null
  subscribe: (onChange: () => void) => () => void
  depsOf?: (theme: BroadcastTheme, verse: VerseRenderData) => unknown[]
}) {
  const height = Math.round((width * 9) / 16)
  const ref = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return
      let frame = 0
      let alive = true
      let drawn: BroadcastTheme | null = null
      let deps: unknown[] | null = null
      let faces = ""
      const draw = () => {
        frame = 0
        const theme = current()
        if (!theme) return
        drawn = theme
        // A photo or logo added since the last draw loads, then draws again.
        ensureThemeImages(theme, tileImages, later)
        // So does a face the theme has started to use, such as italic or a new weight.
        const now = themeFaces(theme).join("|")
        if (now !== faces) {
          faces = now
          void loadThemeFonts(theme).then(later)
        }
        deps = depsOf ? depsOf(theme, verse) : null
        const ctx = sizeCanvas(canvas, width, height)
        if (!ctx) return
        if (theme.background.type === "video") {
          ctx.fillStyle = "#101114"
          ctx.fillRect(0, 0, width, height)
        }
        renderVerse(ctx, theme, verse, {
          scale: width / theme.resolution.width,
          imageCache: tileImages,
        })
      }
      const later = () => {
        if (alive && !frame) frame = requestAnimationFrame(draw)
      }
      const onChange = () => {
        const theme = current()
        if (theme === drawn) return
        if (theme && deps && depsOf && sameDeps(depsOf(theme, verse), deps)) {
          drawn = theme
          return
        }
        later()
      }
      draw()
      const stop = subscribe(onChange)
      return () => {
        alive = false
        stop()
        if (frame) cancelAnimationFrame(frame)
      }
    },
    [verse, width, height, current, subscribe, depsOf],
  )
  return <canvas ref={ref} aria-hidden style={{ width, height, display: "block" }} />
}

/** "Aa" with an effect, drawn by the same code the output uses. */
export function EffectThumb({
  effect,
  size,
  font,
  colour,
}: {
  effect: ThemeTextEffect
  size: number
  font: string
  colour: string
}) {
  const ref = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return
      const ctx = sizeCanvas(canvas, size, size)
      if (!ctx) return
      ctx.fillStyle = "#1b1c20"
      ctx.fillRect(0, 0, size, size)
      // The tile is about a sixth of a verse line, so the effect scales to match.
      const scale = size / 120
      const fontSize = size * 0.42
      ctx.font = `600 ${fontSize}px "${font}", serif`
      ctx.textBaseline = "top"
      ctx.textAlign = "left"
      const text = "Aa"
      const w = ctx.measureText(text).width
      const x = (size - w) / 2
      const y = (size - fontSize * 1.1) / 2
      const style = effectStyle(effect, colour, scale)
      if (style.plate) drawLinePlate(ctx, style.plate.color, x, y, w, fontSize)
      ctx.fillStyle = colour
      drawStyledText(ctx, text, x, y, style)
    },
    [effect, size, font, colour],
  )
  return <canvas ref={ref} aria-hidden style={{ width: size, height: size, display: "block" }} />
}
