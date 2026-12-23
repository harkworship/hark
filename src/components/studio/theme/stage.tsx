/**
 * The Theme Studio stage: a sample verse, or a hymn slide in the Song
 * designer, drawn by the output's renderer, with pick boxes over the words,
 * the reference or title, the label and the logo. The canvas
 * redraws from store subscriptions, so drags and sliders never re-render React
 * here.
 */
import {
  useCallback,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import { EdgeGuide } from "@/components/ui/edge-guide"
import { adaptThemeToScreen, isNonWide, stageResolution } from "@/lib/screen-geometry"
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
import { stageImages } from "./photo-caches"
import { cn } from "@/lib/utils"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import { BlackFrame, LayeredTransition } from "@/components/broadcast/transition-compositor"
import { verseFrames } from "@/components/broadcast/verse-frames"
import { StudioContextMenu, type MenuSpec } from "../shell"
import { track } from "../gesture"
import { resizeBox, type Handle } from "../geometry"
import {
  chorusOnShow,
  previewSize,
  sampleOf,
  themeUi,
  useThemeUi,
  type ThemeTarget,
} from "./studio-ui"
import { fitChip } from "@/lib/song-style"
import { loadThemeFonts, themeFaces } from "@/lib/theme-fonts"
import {
  draft,
  edit,
  logoOf,
  onStage,
  playSpec,
  removeLabel,
  removeOverlay,
  setFocus,
  setLabel,
  setLayer,
  setLayout,
  startPlay,
  stepForDrag,
  updateOverlay,
} from "./actions"
import { canvasHexAt, over, setSlideSampler, videoHexAt } from "../dropper"

/** Space around the slide inside the stage. */
const PAD = 32
/** The toolbar row over the slide in the Song designer, with its gap. */
const TOOLBAR_ROW = 64
/** The fit chip's own line under the toolbar, when the row has no room for it. */
const CHIP_LINE = 32
/** Space between the toolbar and the fit chip on one line. */
const CHIP_GAP = 12

const ROLE_NAMES: Record<string, string> = {
  verse: "Verse text",
  reference: "Reference",
  label: "Label",
  logo: "Logo",
}

/** The name of a pick box: the Song designer has verse and chorus text and a title. */
function roleName(id: string, s: ReturnType<typeof themeUi.get>): string {
  if (s.mode === "song" && id === "verse") return chorusOnShow(s) ? "Chorus text" : "Verse text"
  if (s.mode === "song" && id === "reference") return "Title"
  return ROLE_NAMES[id]!
}

type HitId = "verse" | "reference" | "label" | "logo"

/** Pick box nodes, placed after each draw. */
const hits = new Map<string, HTMLElement>()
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
function perFrame() {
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

function placeHits() {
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

/** The canvas. Its ref callback owns the store subscriptions that redraw it. */
function StageCanvas({ k, width, height }: { k: number; width: number; height: number }) {
  const ref = useCallback(
    (canvas: HTMLCanvasElement | null) => {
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
        if (
          fit?.size !== had?.size ||
          fit?.layout !== had?.layout ||
          fit?.overflow !== had?.overflow
        ) {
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
    },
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
function StageVideo() {
  const theme = useThemeUi((s) => s.hover?.theme ?? s.trial?.theme) ?? null
  // Only a video draft: a drag changes the draft on each move.
  const draftTheme = useBroadcastStore((s) =>
    s.draftTheme?.background.type === "video" ? s.draftTheme : null,
  )
  const t = theme ?? draftTheme
  if (!t || t.background.type !== "video") return null
  return <ThemeVideoBackground theme={t} className="absolute inset-0" />
}

/** Drag the Before and After split. Moves the handle and canvas without a React render. */
function startCompareDrag(e: ReactPointerEvent<HTMLElement>) {
  e.preventDefault()
  e.stopPropagation()
  const page = e.currentTarget.parentElement
  if (!page) return
  const rect = page.getBoundingClientRect()
  const at = (x: number) => Math.min(0.98, Math.max(0.02, (x - rect.left) / rect.width))
  track(
    e.pointerId,
    (ev) => themeUi.set({ compareAt: at(ev.clientX) }),
    () => undefined,
  )
}

function menuFor(id: ThemeTarget): MenuSpec {
  const t = draft()
  if (!t) return []
  const layer = id === "logo" ? (logoOf(t)?.id ?? "logo") : String(id)
  const state = t.layers?.[layer] ?? {}
  const common: MenuSpec = [
    { label: "Hide", onSelect: () => setLayer(layer, { hidden: true }) },
    {
      label: state.locked ? "Unlock" : "Lock",
      onSelect: () => setLayer(layer, { locked: !state.locked }),
    },
  ]
  if (id === "verse" || id === "reference") {
    return [
      { label: "Fonts", onSelect: () => themeUi.set({ sel: id, panel: "fonts" }) },
      { label: "Effects", onSelect: () => themeUi.set({ sel: id, panel: "effects" }) },
      "separator",
      ...common,
    ]
  }
  if (id === "label")
    return [...common, { label: "Remove label", hint: "Del", onSelect: removeLabel }]
  const logo = logoOf(t)
  if (!logo) return common
  return [
    {
      label: "Flip",
      checked: !!logo.flip,
      onSelect: () => updateOverlay(logo.id, { flip: !logo.flip }),
    },
    "separator",
    ...common,
    { label: "Remove logo", hint: "Del", onSelect: () => removeOverlay(logo.id) },
  ]
}

/**
 * Where a pick box's item sits, and how to move it there. A hymn's title sits
 * where its layout puts it, so it does not move on its own.
 */
function mover(t: BroadcastTheme, id: string) {
  if (id === "reference" && themeUi.get().mode === "song") return null
  const logo = id === "logo" ? logoOf(t) : null
  if (logo)
    return {
      layer: logo.id,
      at: { x: logo.x, y: logo.y },
      set: (x: number, y: number, record: boolean) => updateOverlay(logo.id, { x, y }, record),
    }
  if (id === "label" && t.label)
    return {
      layer: "label",
      at: { x: t.label.x, y: t.label.y },
      set: (x: number, y: number, record: boolean) => setLabel({ x, y }, record),
    }
  return {
    layer: id,
    at: { x: t.layout.offsetX, y: t.layout.offsetY },
    set: (x: number, y: number, record: boolean) => setLayout({ offsetX: x, offsetY: y }, record),
  }
}

/** Move the words, the label or the logo by dragging its pick box. */
function startMove(e: ReactPointerEvent<HTMLElement>, id: string, k: number) {
  if (e.button !== 0) return
  e.stopPropagation()
  themeUi.set({ sel: id })
  const t = draft()
  if (!t) return
  const m = mover(t, id)
  if (!m || t.layers?.[m.layer]?.locked) return
  const x0 = e.clientX
  const y0 = e.clientY
  const start = m.at
  let undoStep: (() => void) | null = null
  const writes = perFrame()
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!undoStep && Math.hypot(dx * k, dy * k) < 3) return
      undoStep ??= stepForDrag()
      writes.set(() => m.set(Math.round(start.x + dx), Math.round(start.y + dy), false))
    },
    (end) => {
      if (end) return writes.flush()
      // Esc puts it back where it was, with the undo and redo steps it had.
      writes.cancel()
      undoStep?.()
    },
  )
}

/**
 * Resize the logo from a corner. Shift keeps its shape. The shared geometry
 * keeps the opposite corner still.
 */
function startLogoResize(e: ReactPointerEvent<HTMLElement>, handle: Handle, k: number) {
  if (e.button !== 0) return
  e.stopPropagation()
  e.preventDefault()
  const t = draft()
  const logo = logoOf(t)
  if (!t || !logo || t.layers?.[logo.id]?.locked) return
  const start = { x: logo.x, y: logo.y, w: logo.w, h: logo.h }
  const x0 = e.clientX
  const y0 = e.clientY
  let undoStep: (() => void) | null = null
  const writes = perFrame()
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!undoStep && Math.hypot(dx * k, dy * k) < 3) return
      undoStep ??= stepForDrag()
      const b = resizeBox(start, handle, dx, dy, { keepAspect: ev.shiftKey, min: 24 })
      writes.set(() =>
        updateOverlay(
          logo.id,
          { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
          false,
        ),
      )
    },
    (end) => {
      if (end) return writes.flush()
      writes.cancel()
      undoStep?.()
    },
  )
}

const CORNER_HANDLES: { id: Handle; cls: string }[] = [
  { id: "nw", cls: "-top-1.5 -left-1.5 cursor-nwse-resize" },
  { id: "ne", cls: "-top-1.5 -right-1.5 cursor-nesw-resize" },
  { id: "sw", cls: "-bottom-1.5 -left-1.5 cursor-nesw-resize" },
  { id: "se", cls: "-right-1.5 -bottom-1.5 cursor-nwse-resize" },
]

/** Arrow keys nudge the picked words, label or logo. Del removes the label or the logo. */
function onHitKey(e: React.KeyboardEvent<HTMLElement>, id: string) {
  const t = draft()
  if (!t) return
  const logo = id === "logo" ? logoOf(t) : null
  if (e.key === "Delete" || e.key === "Backspace") {
    if (logo) {
      e.preventDefault()
      removeOverlay(logo.id)
    } else if (id === "label") {
      e.preventDefault()
      removeLabel()
    }
    return
  }
  const dir: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const d = dir[e.key]
  if (!d) return
  const m = mover(t, id)
  if (!m) return
  e.preventDefault()
  if (t.layers?.[m.layer]?.locked) return
  const n = e.shiftKey ? 10 : 1
  m.set(m.at.x + d[0] * n, m.at.y + d[1] * n, true)
}

function HitBox({ id, k }: { id: HitId; k: number }) {
  const on = useThemeUi((s) => s.sel === id)
  const name = useThemeUi((s) => roleName(id, s))
  const fixed = useThemeUi((s) => s.mode === "song" && id === "reference")
  const previewing = useThemeUi((s) => !!s.trial)
  const ref = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return
      hits.set(id, node)
      placeHits()
      return () => {
        if (hits.get(id) === node) hits.delete(id)
      }
    },
    [id],
  )
  return (
    <StudioContextMenu
      spec={() => menuFor(id)}
      title={name}
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
    >
      <button
        ref={ref}
        type="button"
        aria-label={name}
        aria-pressed={on}
        disabled={previewing}
        onPointerDown={(e) => startMove(e, id, k)}
        onClick={() => themeUi.set({ sel: id })}
        onKeyDown={(e) => onHitKey(e, id)}
        className={cn(
          "absolute rounded outline-none hover:ring-1 hover:ring-white/50 focus-visible:shadow-focus disabled:pointer-events-none",
          fixed ? "cursor-pointer" : "cursor-move",
          on && "ring-2 ring-chalk hover:ring-chalk",
        )}
        style={{ display: "none" }}
      >
        {on && (
          <span className="absolute -top-8 left-0 rounded-chip bg-chalk px-2 py-0.5 text-compact font-medium whitespace-nowrap text-ink">
            {name}
          </span>
        )}
        {on &&
          id === "logo" &&
          CORNER_HANDLES.map((h) => (
            <span
              key={h.id}
              aria-hidden
              data-handle={h.id}
              onPointerDown={(e) => startLogoResize(e, h.id, k)}
              className={cn("absolute size-3 rounded-full border border-ink bg-chalk", h.cls)}
            />
          ))}
      </button>
    </StudioContextMenu>
  )
}

/** True when a pointer event started on a pick box or another control on the slide. */
function onControl(e: { target: EventTarget }): boolean {
  return !!(e.target as HTMLElement).closest("button, [data-compare-handle]")
}

/** Click on the slide away from the words picks the background. */
function pickBackground(e: ReactPointerEvent<HTMLDivElement>) {
  if (e.button !== 0 || onControl(e)) return
  themeUi.set({ sel: "background" })
}

/** Double-click on the photo or video gets it ready to move inside the frame. */
function startMovePhoto(e: React.MouseEvent<HTMLDivElement>) {
  if (onControl(e) || themeUi.get().trial) return
  const type = draft()?.background.type
  if (type !== "image" && type !== "video") return
  themeUi.set({ sel: "background", movePhoto: true, panel: null, compare: false })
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
function startPhotoDrag(e: ReactPointerEvent<HTMLElement>, k: number) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const page = e.currentTarget.parentElement
  const t = draft()
  if (!t || !page || t.layers?.background?.locked) return
  const size = pictureSize(t, page)
  if (!size) return
  const { width: W, height: H } = t.resolution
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

/** Arrow keys nudge the photo while it is ready to move. */
function onPhotoKey(e: React.KeyboardEvent<HTMLElement>) {
  const dir: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const d = dir[e.key]
  const t = draft()
  if (!d || !t) return
  e.preventDefault()
  const f = focusOf(t)
  const n = e.shiftKey ? 0.1 : 0.01
  // Arrows move the picture, so the visible part slides the other way.
  setFocus({ x: f.x - d[0] * n, y: f.y - d[1] * n })
}

/** Covers the slide while the photo is ready to move. */
function PhotoMover({ k }: { k: number }) {
  const on = useThemeUi((s) => s.movePhoto)
  const focusRef = useCallback((node: HTMLDivElement | null) => {
    node?.focus()
  }, [])
  if (!on) return null
  return (
    <div
      ref={focusRef}
      role="application"
      aria-label="Move the photo"
      aria-roledescription="Photo position"
      tabIndex={0}
      onPointerDown={(e) => startPhotoDrag(e, k)}
      onKeyDown={onPhotoKey}
      className="absolute inset-0 z-10 cursor-grab ring-2 ring-action ring-inset outline-none focus-visible:shadow-focus active:cursor-grabbing"
    />
  )
}

/**
 * The Play transition run: black, then the theme coming in with the output's
 * own layers and transition. The words layer starts out empty rather than
 * absent, so it animates in after the background the way a verse does on
 * air. It sits over the slide and takes no pointer.
 */
function PlayLayer() {
  const run = useThemeUi((s) => s.play)
  // Mounted on black; the next frame brings the theme in, so the change animates.
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const id = requestAnimationFrame(startPlay)
    return () => cancelAnimationFrame(id)
  }, [])
  if (!run) return null
  const spec = playSpec(run.theme)
  const playTheme = adaptThemeToScreen(run.theme, previewSize())
  const frames = run.on ? verseFrames(playTheme, run.verse, spec) : null
  return (
    <div
      key={run.id}
      ref={ref}
      aria-hidden
      data-testid="play-layer"
      data-on={run.on ? "" : undefined}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden bg-black"
    >
      <LayeredTransition
        transition={spec}
        backgroundKey={run.on ? "play:bg" : "play:black"}
        background={frames?.background ?? <BlackFrame />}
        foregroundKey={run.on ? "play:fg" : "play:empty"}
        foreground={frames?.foreground ?? <span />}
      />
    </div>
  )
}

function PageKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.target !== e.currentTarget) return
  const t = draft()
  if (!t || themeUi.get().sel !== "background") return
  if ((e.key === "Delete" || e.key === "Backspace") && t.background.type === "image") {
    e.preventDefault()
    edit((th) => ({
      ...th,
      background: {
        ...th.background,
        type: "solid",
        image: null,
        adjust: null,
        filter: null,
        focus: null,
      },
    }))
  }
}

/**
 * "Layout 40 pt · Fitted to 36 pt", above the slide's top-right corner and
 * level with the toolbar, when a hymn slide's words shrank to fit. Amber when
 * even 24 pt runs over.
 */
function FitChip() {
  const fit = useThemeUi((s) => (s.mode === "song" ? s.fit : null))
  const text = fitChip(fit)
  if (!text) return null
  return (
    <span
      role="status"
      data-testid="fit-chip"
      className={cn(
        "block rounded-chip bg-ink/85 px-2.5 py-0.5 text-compact font-medium whitespace-nowrap text-white",
        fit?.overflow && "bg-warning text-ink",
      )}
    >
      {text}
    </span>
  )
}

/**
 * Watch the toolbar row's width, the toolbar's and the fit chip's, and say
 * whether the chip needs its own line. The toolbar is never narrowed by the
 * chip, so the answer does not feed back into what it measures.
 */
function watchChipRoom(node: HTMLDivElement | null, onChange: (ownLine: boolean) => void) {
  if (!node) return
  const bar = node.querySelector("[data-stage-bar]")
  const chip = node.querySelector("[data-stage-chip]")
  if (!bar || !chip) return
  const widths = new Map<Element, number>()
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) widths.set(e.target, e.contentRect.width)
    const room = widths.get(node) ?? 0
    const c = widths.get(chip) ?? 0
    onChange(c > 0 && (widths.get(bar) ?? 0) + CHIP_GAP + c > room)
  })
  ro.observe(node)
  ro.observe(bar)
  ro.observe(chip)
  return () => ro.disconnect()
}

/**
 * The slide on the stage, centred. A `toolbar` sits in a row above it, from
 * the slide's left edge, with the fit chip at the slide's right edge. A row
 * wider than the slide grows to the right, then to the left, and never past
 * the stage. When the chip has no room beside the toolbar it takes its own
 * line above the slide's right corner, and the slide fits under both.
 */
export function ThemeStage({ toolbar }: { toolbar?: ReactNode } = {}) {
  const [chipLine, setChipLine] = useState(false)
  const rowRef = useCallback((node: HTMLDivElement | null) => watchChipRoom(node, setChipLine), [])
  const row = toolbar ? TOOLBAR_ROW + (chipLine ? CHIP_LINE : 0) : 0
  const zoom = useThemeUi((s) => s.zoom)
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const previewShape = useThemeUi((s) => s.previewShape)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const bgPicked = useThemeUi((s) => s.sel === "background")
  const hasLogo = useBroadcastStore((s) => !!logoOf(s.draftTheme))
  const hasLabel = useBroadcastStore((s) => !!s.draftTheme?.label?.text)
  const themeW = useBroadcastStore((s) => s.draftTheme?.resolution.width ?? 1920)
  const themeH = useBroadcastStore((s) => s.draftTheme?.resolution.height ?? 1080)
  const preview = previewShape ?? (isNonWide(monitorSize) ? stageResolution(monitorSize) : null)
  const resW = preview?.width ?? themeW
  const resH = preview?.height ?? themeH
  const [size, setSize] = useState({ w: 0, h: 0 })

  const stageRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry!.contentRect
        setSize({ w: width, h: height })
        const fit = Math.min((width - PAD * 2) / resW, (height - PAD * 2 - row) / resH)
        if (fit > 0) themeUi.set({ fitScale: fit })
      })
      ro.observe(node)
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        const ui = themeUi.get()
        const cur = ui.zoom ?? ui.fitScale
        const next = Math.min(2, Math.max(0.1, cur * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
        themeUi.set({ zoom: Math.round(next * 100) / 100 })
      }
      node.addEventListener("wheel", onWheel, { passive: false })
      return () => {
        ro.disconnect()
        node.removeEventListener("wheel", onWheel)
      }
    },
    [resW, resH, row],
  )

  const fit =
    size.w > 0
      ? Math.max(0.05, Math.min((size.w - PAD * 2) / resW, (size.h - PAD * 2 - row) / resH))
      : 0
  const k = zoom ?? fit
  const pageW = Math.round(resW * k)
  const pageH = Math.round(resH * k)
  // The slide's column spans the stage inside its padding, so the slide sits
  // in the middle and the toolbar row can be wider than a small slide.
  const colW = Math.max(pageW, Math.floor(size.w) - PAD * 2)
  const side = (colW - pageW) / 2

  return (
    <div
      ref={stageRef}
      data-testid="theme-stage"
      className="relative min-h-0 flex-1 overflow-auto"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) themeUi.set({ sel: null })
      }}
    >
      <div
        className="flex items-center justify-center"
        style={{
          minWidth: "100%",
          minHeight: "100%",
          width: pageW + PAD * 2,
          height: pageH + PAD * 2 + row,
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) themeUi.set({ sel: null })
        }}
      >
        {k > 0 && (
          <div
            data-testid="stage-column"
            className="relative flex shrink-0 flex-col items-start"
            style={{ width: colW }}
          >
            {toolbar ? (
              // One line: [space][toolbar][grow][chip][space]. The spaces line
              // the toolbar up with the slide's left edge and the chip with its
              // right; the right one gives way first. With the chip on its own
              // line, `contents` turns into two rows of the same pieces.
              <div
                ref={rowRef}
                data-testid="stage-toolbar-row"
                data-chip-line={chipLine ? "" : undefined}
                className={cn("flex", chipLine ? "flex-col" : "h-14 items-center")}
                style={{ width: colW, marginBottom: TOOLBAR_ROW - 56 }}
              >
                <div className={chipLine ? "flex h-14 items-center" : "contents"}>
                  <span style={{ flex: `0 1 ${side}px` }} />
                  <div data-stage-bar className="flex w-max shrink-0" style={{ maxWidth: colW }}>
                    {toolbar}
                  </div>
                </div>
                <div className={chipLine ? "flex h-8 items-center" : "contents"}>
                  <span className="flex-1" />
                  <div data-stage-chip className="ml-3 w-max shrink-0 empty:hidden">
                    <FitChip />
                  </div>
                  <span style={{ flex: `0 1000 ${side}px` }} />
                </div>
              </div>
            ) : (
              <span className="absolute bottom-full mb-1 flex" style={{ right: side }}>
                <FitChip />
              </span>
            )}
            <div
              role="group"
              aria-label="Slide"
              data-pick-stage
              tabIndex={0}
              onPointerDown={pickBackground}
              onDoubleClick={startMovePhoto}
              onKeyDown={PageKeys}
              className={cn(
                "relative shrink-0 overflow-hidden rounded bg-black outline-none focus-visible:shadow-focus",
                bgPicked && "ring-2 ring-chalk",
              )}
              style={{ width: pageW, height: pageH, marginLeft: side }}
            >
              <StageVideo />
              <StageCanvas k={k} width={pageW} height={pageH} />
              {edgeGuide && <EdgeGuide />}
              <span
                data-compare-handle
                aria-hidden
                onPointerDown={startCompareDrag}
                className="absolute top-0 bottom-0 z-10 w-6 -translate-x-1/2 cursor-ew-resize"
                style={{ display: "none" }}
              >
                <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-chalk" />
                <span className="absolute top-3 right-4 rounded-chip bg-ink/80 px-2 py-0.5 text-compact text-text">
                  Before
                </span>
                <span className="absolute top-3 left-4 rounded-chip bg-ink/80 px-2 py-0.5 text-compact text-text">
                  After
                </span>
              </span>
              <HitBox id="verse" k={k} />
              <HitBox id="reference" k={k} />
              {hasLabel && <HitBox id="label" k={k} />}
              {hasLogo && <HitBox id="logo" k={k} />}
              <PhotoMover k={k} />
              <PlayLayer />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
