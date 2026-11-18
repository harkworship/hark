/**
 * The Theme Studio stage: a sample verse drawn by the output's renderer, with
 * pick boxes over the verse, the reference and the logo. The canvas redraws
 * from store subscriptions, so drags and sliders never re-render React here.
 */
import { useCallback, useState, type PointerEvent as ReactPointerEvent } from "react"
import type { BroadcastTheme } from "@/types/broadcast"
import { useBroadcastStore } from "@/stores"
import { isLayerHidden, renderVerse, type VerseLayoutMetrics } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { cn } from "@/lib/utils"
import { ThemeVideoBackground } from "@/components/broadcast/theme-video-background"
import { StudioContextMenu, type MenuSpec } from "../shell"
import { track } from "../gesture"
import { SAMPLES } from "./samples"
import { themeUi, useThemeUi, type ThemeTarget } from "./studio-ui"
import { loadThemeFonts } from "./fonts"
import {
  draft,
  edit,
  logoOf,
  removeOverlay,
  setLayer,
  setLayout,
  shown,
  step,
  updateOverlay,
} from "./actions"

/** Space around the slide inside the stage. */
const PAD = 32

const ROLE_NAMES: Record<string, string> = {
  verse: "Verse text",
  reference: "Reference",
  logo: "Logo",
}

/** Images the stage has loaded. */
const stageImages = new Map<string, HTMLImageElement>()

/** Pick box nodes, placed after each draw. */
const hits = new Map<string, HTMLElement>()
let lastPlacement: { metrics: VerseLayoutMetrics | null; theme: BroadcastTheme; k: number } | null =
  null

function placeHits() {
  if (!lastPlacement) return
  const { metrics, theme, k } = lastPlacement
  const boxes: Record<string, { x: number; y: number; width: number; height: number } | null> = {
    verse: isLayerHidden(theme, "verse") ? null : (metrics?.verseRect ?? null),
    reference: isLayerHidden(theme, "reference") ? null : (metrics?.referenceRect ?? null),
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

/** The theme with its photo adjustments off, for the Before side of Compare. */
function before(t: BroadcastTheme): BroadcastTheme {
  return { ...t, background: { ...t.background, adjust: null } }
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
        const theme = shown()
        const ctx = canvas.getContext("2d")
        if (!theme || !ctx) return
        const ui = themeUi.get()
        const verse = SAMPLES[ui.sample]?.verse ?? SAMPLES[0].verse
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
        lastPlacement = { metrics, theme, k }
        placeHits()
      }
      const redraw = () => {
        if (!frame) frame = requestAnimationFrame(draw)
      }
      const prime = () => {
        const t = shown()
        if (!t) return
        ensureThemeImages(t, stageImages, redraw)
        void loadThemeFonts(t).then(redraw)
      }
      prime()
      draw()
      const unsubDraft = useBroadcastStore.subscribe((s, prev) => {
        if (s.draftTheme === prev.draftTheme) return
        prime()
        redraw()
      })
      const unsubUi = useThemeUi.subscribe((s, prev) => {
        if (
          s.trial === prev.trial &&
          s.sample === prev.sample &&
          s.compare === prev.compare &&
          s.compareAt === prev.compareAt
        )
          return
        if (s.trial !== prev.trial) prime()
        redraw()
      })
      return () => {
        alive = false
        if (frame) cancelAnimationFrame(frame)
        unsubDraft()
        unsubUi()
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
  const theme = useThemeUi((s) => s.trial?.theme) ?? null
  const draftTheme = useBroadcastStore((s) => s.draftTheme)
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

/** Move the words or the logo by dragging its pick box. */
function startMove(e: ReactPointerEvent<HTMLElement>, id: string, k: number) {
  if (e.button !== 0) return
  e.stopPropagation()
  themeUi.set({ sel: id })
  const t = draft()
  if (!t) return
  const logo = id === "logo" ? logoOf(t) : null
  const layerId = logo ? logo.id : id
  if (t.layers?.[layerId]?.locked) return
  const x0 = e.clientX
  const y0 = e.clientY
  const start = logo ? { x: logo.x, y: logo.y } : { x: t.layout.offsetX, y: t.layout.offsetY }
  let moved = false
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!moved && Math.hypot(dx * k, dy * k) < 3) return
      if (!moved) step()
      moved = true
      const x = Math.round(start.x + dx)
      const y = Math.round(start.y + dy)
      if (logo) updateOverlay(logo.id, { x, y }, false)
      else setLayout({ offsetX: x, offsetY: y }, false)
    },
    (end) => {
      // Esc puts it back where it was.
      if (!end && moved) {
        if (logo) updateOverlay(logo.id, { x: start.x, y: start.y }, false)
        else setLayout({ offsetX: start.x, offsetY: start.y }, false)
      }
    },
  )
}

/** Arrow keys nudge the picked words or logo. Del removes the logo or the photo. */
function onHitKey(e: React.KeyboardEvent<HTMLElement>, id: string) {
  const t = draft()
  if (!t) return
  const logo = id === "logo" ? logoOf(t) : null
  if (e.key === "Delete" || e.key === "Backspace") {
    if (logo) {
      e.preventDefault()
      removeOverlay(logo.id)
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
  e.preventDefault()
  if (t.layers?.[logo ? logo.id : id]?.locked) return
  const n = e.shiftKey ? 10 : 1
  if (logo) updateOverlay(logo.id, { x: logo.x + d[0] * n, y: logo.y + d[1] * n })
  else setLayout({ offsetX: t.layout.offsetX + d[0] * n, offsetY: t.layout.offsetY + d[1] * n })
}

function HitBox({ id, k }: { id: "verse" | "reference" | "logo"; k: number }) {
  const on = useThemeUi((s) => s.sel === id)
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
      title={ROLE_NAMES[id]}
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
    >
      <button
        ref={ref}
        type="button"
        aria-label={ROLE_NAMES[id]}
        aria-pressed={on}
        disabled={previewing}
        onPointerDown={(e) => startMove(e, id, k)}
        onClick={() => themeUi.set({ sel: id })}
        onKeyDown={(e) => onHitKey(e, id)}
        className={cn(
          "absolute cursor-move rounded-[6px] outline-none hover:ring-1 hover:ring-white/50 focus-visible:shadow-focus disabled:pointer-events-none",
          on && "ring-2 ring-chalk hover:ring-chalk",
        )}
        style={{ display: "none" }}
      >
        {on && (
          <span className="absolute -top-8 left-0 rounded-chip bg-chalk px-2 py-0.5 text-[13px] font-medium whitespace-nowrap text-ink">
            {ROLE_NAMES[id]}
          </span>
        )}
      </button>
    </StudioContextMenu>
  )
}

/** Click on the slide away from the words picks the background. */
function pickBackground(e: ReactPointerEvent<HTMLDivElement>) {
  if (e.button !== 0 || e.target !== e.currentTarget) return
  themeUi.set({ sel: "background" })
}

function PageKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.target !== e.currentTarget) return
  const t = draft()
  if (!t || themeUi.get().sel !== "background") return
  if ((e.key === "Delete" || e.key === "Backspace") && t.background.type === "image") {
    e.preventDefault()
    edit((th) => ({
      ...th,
      background: { ...th.background, type: "solid", image: null, adjust: null },
    }))
  }
}

export function ThemeStage() {
  const zoom = useThemeUi((s) => s.zoom)
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const bgPicked = useThemeUi((s) => s.sel === "background")
  const hasLogo = useBroadcastStore((s) => !!logoOf(s.draftTheme))
  const resW = useBroadcastStore((s) => s.draftTheme?.resolution.width ?? 1920)
  const resH = useBroadcastStore((s) => s.draftTheme?.resolution.height ?? 1080)
  const [size, setSize] = useState({ w: 0, h: 0 })

  const stageRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect
        setSize({ w: width, h: height })
        const fit = Math.min((width - PAD * 2) / resW, (height - PAD * 2) / resH)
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
    [resW, resH],
  )

  const fit =
    size.w > 0 ? Math.max(0.05, Math.min((size.w - PAD * 2) / resW, (size.h - PAD * 2) / resH)) : 0
  const k = zoom ?? fit
  const pageW = Math.round(resW * k)
  const pageH = Math.round(resH * k)

  return (
    <div
      ref={stageRef}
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
          height: pageH + PAD * 2,
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) themeUi.set({ sel: null })
        }}
      >
        {k > 0 && (
          <div
            role="group"
            aria-label="Slide"
            tabIndex={0}
            onPointerDown={pickBackground}
            onKeyDown={PageKeys}
            className={cn(
              "relative shrink-0 overflow-hidden rounded-[4px] bg-black outline-none focus-visible:shadow-focus",
              bgPicked && "ring-2 ring-chalk",
            )}
            style={{ width: pageW, height: pageH }}
          >
            <StageVideo />
            <StageCanvas k={k} width={pageW} height={pageH} />
            {edgeGuide && (
              <div
                aria-hidden
                data-testid="edge-guide"
                className="pointer-events-none absolute inset-[5%] rounded-[2px] border border-dashed border-white/50"
              />
            )}
            <span
              data-compare-handle
              aria-hidden
              onPointerDown={startCompareDrag}
              className="absolute top-0 bottom-0 z-10 w-6 -translate-x-1/2 cursor-ew-resize"
              style={{ display: "none" }}
            >
              <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-chalk" />
              <span className="absolute top-3 right-4 rounded-chip bg-ink/80 px-2 py-0.5 text-[13px] text-text">
                Before
              </span>
              <span className="absolute top-3 left-4 rounded-chip bg-ink/80 px-2 py-0.5 text-[13px] text-text">
                After
              </span>
            </span>
            <HitBox id="verse" k={k} />
            <HitBox id="reference" k={k} />
            {hasLogo && <HitBox id="logo" k={k} />}
          </div>
        )}
      </div>
    </div>
  )
}
