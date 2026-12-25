/**
 * Drawing the slide, and the photo drag that moves it. The photo position, the
 * last layout and the pick boxes change here without a React render, so a slow
 * computer keeps up with the pointer.
 */
import type { PointerEvent as ReactPointerEvent } from "react"
import { adaptThemeToScreen } from "@/lib/screen-geometry"
import type { BroadcastTheme, ThemeBackgroundFocus } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import {
  isLayerHidden,
  labelRect,
  renderVerse,
  type VerseLayoutMetrics,
  type VerseLayoutRect,
} from "@/lib/verse-renderer"
import { focusOf, objectPosition, placePicture } from "@/lib/background-adjust"
import { ensureThemeImages } from "@/lib/theme-images"
import { stageImages } from "../photo-caches"
import { track } from "../../gesture"
import { previewSize, sampleOf, themeUi, useThemeUi } from "../studio-ui"
import { loadThemeFonts, themeFaces } from "@/lib/theme-fonts"
import { draft, logoOf, onStage, setFocus } from "../actions"
import { canvasHexAt, over, setSlideSampler, videoHexAt } from "../../dropper"

/** Pick box nodes, placed after each draw. */
export const hits = new Map<string, HTMLElement>()

let lastPlacement: {
  metrics: VerseLayoutMetrics | null
  theme: BroadcastTheme
  k: number
  label: VerseLayoutRect | null
} | null = null

/** Redraws the stage canvas. Set while the canvas is mounted. */
let redrawStage: (() => void) | null = null

/** Draws the stage canvas now, in place of a frame it has waiting. */
let drawStageNow: (() => void) | null = null

/**
 * Holds a drag's latest write and makes it once per animation frame. A live
 * theme goes to the output on each write, so this keeps that to one a frame.
 */
export function perFrame() {
  let pending: (() => void) | null = null
  let id = 0
  const run = () => {
    id = 0
    const write = pending
    pending = null
    write?.()
    // Draw in this frame too, so the slide does not trail the pointer by one.
    drawStageNow?.()
  }
  return {
    set(write: () => void) {
      pending = write
      id ||= requestAnimationFrame(run)
    },
    /** Make the waiting write now. */
    flush() {
      if (!id) return
      cancelAnimationFrame(id)
      run()
    },
    /** Drop the waiting write. */
    cancel() {
      if (id) cancelAnimationFrame(id)
      id = 0
      pending = null
    },
  }
}

/** The photo position while it is being dragged. Only the canvas and the video see it. */
let focusDrag: ThemeBackgroundFocus | null = null

export function placeHits() {
  if (!lastPlacement) return
  const { metrics, theme, k } = lastPlacement
  const boxes: Record<string, VerseLayoutRect | null> = {
    verse: isLayerHidden(theme, "verse") ? null : (metrics?.verseRect ?? null),
    reference: isLayerHidden(theme, "reference") ? null : (metrics?.referenceRect ?? null),
    label: isLayerHidden(theme, "label") ? null : lastPlacement.label,
  }
  const logo = logoOf(theme)
  boxes.logo =
    logo && !isLayerHidden(theme, logo.id)
      ? { x: logo.x * k, y: logo.y * k, width: logo.w * k, height: logo.h * k }
      : null
  for (const [id, node] of hits) {
    const r = boxes[id]
    if (!r) {
      node.style.display = "none"
      continue
    }
    node.style.display = ""
    node.style.left = `${r.x - 4}px`
    node.style.top = `${r.y - 4}px`
    node.style.width = `${r.width + 8}px`
    node.style.height = `${r.height + 8}px`
  }
}

/** The theme with its photo adjustments and filter off, for the Before side of Compare. */
function before(t: BroadcastTheme): BroadcastTheme {
  return { ...t, background: { ...t.background, adjust: null, filter: null } }
}

/** The label's box on the stage, in stage pixels. */
function stageLabelRect(ctx: CanvasRenderingContext2D, t: BroadcastTheme, k: number) {
  const l = t.label
  if (!l?.text) return null
  return labelRect(ctx, { ...l, fontSize: l.fontSize * k, x: l.x * k, y: l.y * k })
}

/** Keeps the canvas drawn, from the store subscriptions it starts. Returns what stops them. */
export function keepDrawn(
  canvas: HTMLCanvasElement | null,
  k: number,
  width: number,
  height: number,
) {
  if (!canvas || width <= 0) return
  let frame = 0
  let alive = true
  const handle = canvas.parentElement?.querySelector<HTMLElement>("[data-compare-handle]")
  const draw = () => {
    frame = 0
    if (!alive) return
    const onTop = onStage()
    const raw =
      onTop && focusDrag
        ? { ...onTop, background: { ...onTop.background, focus: focusDrag } }
        : onTop
    const theme = raw ? adaptThemeToScreen(raw, previewSize()) : null
    const ctx = canvas.getContext("2d")
    if (!theme || !ctx) return
    const ui = themeUi.get()
    const verse = sampleOf(ui)
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const opts = { scale: k, imageCache: stageImages }
    const metrics = renderVerse(ctx, theme, verse, opts)
    const comparing = ui.compare && theme.background.type === "image"
    if (comparing) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, width * ui.compareAt, height)
      ctx.clip()
      ctx.clearRect(0, 0, width, height)
      renderVerse(ctx, before(theme), verse, opts)
      ctx.restore()
    }
    if (handle) {
      handle.style.display = comparing ? "" : "none"
      handle.style.left = `${ui.compareAt * 100}%`
    }
    lastPlacement = { metrics, theme, k, label: stageLabelRect(ctx, theme, k) }
    placeHits()
    // The fitted size, for the chip and the Layouts drawer. Set only when it changes.
    const fit = metrics?.song?.fit ?? null
    const had = ui.fit
    if (fit?.size !== had?.size || fit?.layout !== had?.layout || fit?.overflow !== had?.overflow) {
      themeUi.set({ fit })
    }
  }
  const redraw = () => {
    if (!frame) frame = requestAnimationFrame(draw)
  }
  redrawStage = redraw
  const drawNow = () => {
    if (frame) cancelAnimationFrame(frame)
    draw()
  }
  drawStageNow = drawNow
  // Fonts load again only when the faces change: a settled load would
  // still queue a second draw behind each drag frame.
  let faces: string | null = null
  const prime = () => {
    const t = onStage()
    if (!t) return
    // Pick from slide reads this canvas, so its photos must be readable.
    ensureThemeImages(t, stageImages, redraw, "all", true)
    const now = themeFaces(t).join("|")
    if (now === faces) return
    faces = now
    void loadThemeFonts(t).then(redraw)
  }
  prime()
  draw()
  // Where the canvas is see-through, the video background shows below it.
  const stopSampling = setSlideSampler((x, y) =>
    canvasHexAt(canvas, x, y, () => {
      const video = canvas.parentElement?.querySelector<HTMLVideoElement>("[data-theme-video]")
      // Black shows where the video is see-through or doesn't reach.
      return video ? (over(videoHexAt(video, x, y), "#000000") ?? "#000000") : null
    }),
  )
  const unsubDraft = useBroadcastStore.subscribe((s, prev) => {
    if (s.draftTheme === prev.draftTheme) return
    prime()
    redraw()
  })
  const unsubUi = useThemeUi.subscribe((s, prev) => {
    if (
      s.trial === prev.trial &&
      s.hover === prev.hover &&
      s.sample === prev.sample &&
      s.samples === prev.samples &&
      s.compare === prev.compare &&
      s.compareAt === prev.compareAt &&
      s.previewShape === prev.previewShape
    )
      return
    if (s.trial !== prev.trial || s.hover !== prev.hover) prime()
    redraw()
  })
  const unsubOut = useOutputStore.subscribe((s, prev) => {
    if (s.monitor?.size !== prev.monitor?.size && !themeUi.get().previewShape) redraw()
  })
  return () => {
    alive = false
    if (redrawStage === redraw) redrawStage = null
    if (drawStageNow === drawNow) drawStageNow = null
    if (frame) cancelAnimationFrame(frame)
    stopSampling()
    unsubDraft()
    unsubUi()
    unsubOut()
  }
}

/** The picture's own size, from the loaded photo or the playing video. */
function pictureSize(t: BroadcastTheme, page: HTMLElement): { w: number; h: number } | null {
  const bg = t.background
  if (bg.type === "image" && bg.image) {
    const img = stageImages.get(bg.image.url)
    return img?.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null
  }
  if (bg.type === "video") {
    const v = page.querySelector<HTMLVideoElement>("[data-theme-video]")
    return v?.videoWidth ? { w: v.videoWidth, h: v.videoHeight } : null
  }
  return null
}

function fitOf(t: BroadcastTheme): "cover" | "contain" | "stretch" {
  return (
    (t.background.type === "video" ? t.background.video?.fit : t.background.image?.fit) ?? "cover"
  )
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/**
 * Drag the photo inside the frame. The canvas and the video follow the
 * pointer without touching the store. Letting go saves the spot as one undo
 * step; Esc puts it back.
 */
export function startPhotoDrag(e: ReactPointerEvent<HTMLElement>, k: number) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const page = e.currentTarget.parentElement
  const t = draft()
  if (!t || !page || t.layers?.background?.locked) return
  const size = pictureSize(t, page)
  if (!size) return
  // The frame the stage draws, which has the screen's shape.
  const { width: W, height: H } = adaptThemeToScreen(t, previewSize()).resolution
  const at = placePicture(size.w, size.h, W, H, fitOf(t))
  // How far the picture can travel on each axis. Zero means it fits exactly.
  const spanX = W - at.w
  const spanY = H - at.h
  const f0 = focusOf(t)
  const video = page.querySelector<HTMLVideoElement>("[data-theme-video]")
  const x0 = e.clientX
  const y0 = e.clientY
  let moved = false
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!moved && Math.hypot(dx * k, dy * k) < 2) return
      moved = true
      focusDrag = {
        x: Math.abs(spanX) > 0.5 ? clamp01(f0.x + dx / spanX) : f0.x,
        y: Math.abs(spanY) > 0.5 ? clamp01(f0.y + dy / spanY) : f0.y,
      }
      if (video) video.style.objectPosition = objectPosition(focusDrag)
      redrawStage?.()
    },
    (end) => {
      const f = focusDrag
      focusDrag = null
      if (end && moved && f) setFocus(f)
      else {
        if (video) video.style.objectPosition = objectPosition(f0)
        redrawStage?.()
      }
    },
  )
}
