import { useEffect, useRef, useState, useCallback } from "react"
import * as fabric from "fabric"
import { useBroadcastStore } from "@/stores"
import { renderVerse } from "@/lib/verse-renderer"
import { ensureThemeImages } from "@/lib/theme-images"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  SearchIcon,
  PlusIcon,
  MinusIcon,
  MousePointer2Icon,
  Grid3X3Icon,
  MaximizeIcon,
  SquareIcon,
  CircleIcon,
  ImageIcon,
  Trash2Icon,
} from "lucide-react"
import { selectedOverlayId } from "@/stores/broadcast-store"
import type { BroadcastTheme, VerseRenderData, ThemeOverlay } from "@/types"

const WS_WIDTH = 1920
const WS_HEIGHT = 1080
const DESIGNER_SAMPLE_VERSE: VerseRenderData = {
  reference: "Genesis 1:1 (KJV)",
  segments: [{ verseNumber: 1, text: "In the beginning God created the heaven and the earth." }],
}

// The Song tab previews a multi-line stanza (the renderer honors \n hard breaks).
const DESIGNER_SAMPLE_SONG: VerseRenderData = {
  reference: "Amazing Grace — Verse 1",
  segments: [
    {
      text: "Amazing grace! how sweet the sound,\nThat saved a wretch like me!\nI once was lost, but now am found,\nWas blind, but now I see.",
    },
  ],
}

/** A transparent, movable Fabric rect proxy for an overlay element. */
type OverlayHandle = fabric.Rect & { overlayId?: string }

/**
 * Position a handle over its overlay. Coords are anchored to the workspace's
 * true TOP-LEFT — `workspace.left/top` is the *center* (the rect has a center
 * origin after `centerObject`), so we must use `getPointByOrigin` like the
 * verse/reference regions do, or handles end up off by half the canvas.
 */
function applyOverlayToHandle(handle: fabric.Rect, o: ThemeOverlay, workspace: fabric.Rect): void {
  const tl = workspace.getPointByOrigin("left", "top")
  handle.set({
    left: tl.x + o.x + o.w / 2,
    top: tl.y + o.y + o.h / 2,
    width: o.w,
    height: o.h,
    scaleX: 1,
    scaleY: 1,
    angle: o.rotation,
  })
  handle.setCoords()
}

/** Read a handle's transform back into overlay (design-px) geometry. */
function readHandleGeometry(handle: fabric.Rect, workspace: fabric.Rect) {
  const tl = workspace.getPointByOrigin("left", "top")
  const w = (handle.width ?? 0) * (handle.scaleX ?? 1)
  const h = (handle.height ?? 0) * (handle.scaleY ?? 1)
  return {
    x: Math.round((handle.left ?? 0) - tl.x - w / 2),
    y: Math.round((handle.top ?? 0) - tl.y - h / 2),
    w: Math.round(w),
    h: Math.round(h),
    rotation: Math.round(handle.angle ?? 0),
  }
}

export function DesignCanvas() {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasElRef = useRef<HTMLCanvasElement>(null)
  const fabricRef = useRef<fabric.Canvas | null>(null)
  const latestThemeRef = useRef<BroadcastTheme | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  const imageRequestsRef = useRef<Map<string, Promise<HTMLImageElement>>>(new Map())
  const objectsRef = useRef<{
    workspace: fabric.Rect | null
    referenceRegion: fabric.Rect | null
    verseRegion: fabric.Rect | null
  }>({ workspace: null, referenceRegion: null, verseRegion: null })
  const overlayHandlesRef = useRef<Map<string, fabric.Rect>>(new Map())
  const draggingOverlayIdRef = useRef<string | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)

  const draftTheme = useBroadcastStore((s) => s.draftTheme)
  const editingThemeId = useBroadcastStore((s) => s.editingThemeId)
  const selectedElement = useBroadcastStore((s) => s.selectedElement)
  const designerTab = useBroadcastStore((s) => s.designerTab)
  const [zoomLevel, setZoomLevel] = useState(0)
  const [showGrid, setShowGrid] = useState(false)
  const gridRef = useRef<fabric.Line[]>([])

  const resyncLatestTheme = useCallback(() => {
    const latestTheme = latestThemeRef.current
    const canvas = fabricRef.current
    if (!latestTheme || !canvas) return
    void syncThemeToCanvas(
      latestTheme,
      objectsRef,
      canvas,
      imageCacheRef.current,
      imageRequestsRef.current
    )
  }, [])

  // Re-render the preview sample when switching the Scripture/Song tab.
  useEffect(() => {
    resyncLatestTheme()
  }, [designerTab, resyncLatestTheme])

  // Preload background + overlay images so the baked bitmap shows them.
  useEffect(() => {
    if (draftTheme) ensureThemeImages(draftTheme, imageCacheRef.current, resyncLatestTheme)
  }, [draftTheme, resyncLatestTheme])

  // Keep a movable/resizable Fabric handle per overlay in sync with the model.
  const syncOverlayHandles = useCallback(() => {
    const canvas = fabricRef.current
    const workspace = objectsRef.current.workspace
    if (!canvas || !workspace) return
    const overlays = useBroadcastStore.getState().draftTheme?.overlays ?? []
    const handles = overlayHandlesRef.current
    const present = new Set(overlays.map((o) => o.id))
    for (const [id, h] of handles) {
      if (!present.has(id)) {
        canvas.remove(h)
        handles.delete(id)
      }
    }
    for (const o of overlays) {
      let h = handles.get(o.id)
      if (!h) {
        h = new fabric.Rect({
          originX: "center",
          originY: "center",
          fill: "rgba(0,0,0,0.001)",
          borderColor: "#38d6ff",
          cornerColor: "#38d6ff",
          cornerStrokeColor: "#1a2e05",
          cornerSize: 12,
          transparentCorners: false,
          objectCaching: false,
          selectable: true,
          evented: true,
          hasControls: true,
          hasBorders: true,
          lockScalingFlip: true,
        })
        ;(h as OverlayHandle).overlayId = o.id
        canvas.add(h)
        handles.set(o.id, h)
      }
      if (o.id !== draggingOverlayIdRef.current) applyOverlayToHandle(h, o, workspace)
      canvas.bringObjectToFront(h)
    }
    canvas.requestRenderAll()
  }, [])

  useEffect(() => {
    syncOverlayHandles()
  }, [draftTheme, syncOverlayHandles])

  // Delete / Backspace removes the selected overlay (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return
      const id = selectedOverlayId(useBroadcastStore.getState().selectedElement)
      if (!id) return
      e.preventDefault()
      useBroadcastStore.getState().deleteOverlay(id)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // Auto-zoom: fit workspace into container
  const autoZoom = useCallback(() => {
    const canvas = fabricRef.current
    const container = containerRef.current
    const workspace = objectsRef.current.workspace
    if (!canvas || !container || !workspace) return

    const cw = container.offsetWidth
    const ch = container.offsetHeight
    canvas.setDimensions({ width: cw, height: ch })

    // Reset viewport
    const identity: fabric.TMat2D = [1, 0, 0, 1, 0, 0]
    canvas.setViewportTransform(identity)

    // Calculate zoom to fit workspace with padding
    const scale = fabric.util.findScaleToFit(workspace, { width: cw, height: ch }) * 0.85
    canvas.setZoom(scale)

    // Center the workspace
    const wsCenter = workspace.getCenterPoint()
    const vpTransform = canvas.viewportTransform!
    vpTransform[4] = cw / 2 - wsCenter.x * vpTransform[0]
    vpTransform[5] = ch / 2 - wsCenter.y * vpTransform[3]
    canvas.setViewportTransform(vpTransform)
    canvas.requestRenderAll()
    resyncLatestTheme()

    setZoomLevel(Math.round(scale * 100))
  }, [resyncLatestTheme])

  // Initialize Fabric canvas + workspace
  useEffect(() => {
    if (!canvasElRef.current || !containerRef.current || !editingThemeId) return

    const overlayHandles = overlayHandlesRef.current
    const canvas = new fabric.Canvas(canvasElRef.current, {
      backgroundColor: "#18181b",
      controlsAboveOverlay: true,
    })

    // Set canvas to container size
    const cw = containerRef.current.offsetWidth
    const ch = containerRef.current.offsetHeight
    canvas.setDimensions({ width: cw, height: ch })

    // Create workspace rect (the 1920x1080 "page")
    const workspace = new fabric.Rect({
      width: WS_WIDTH,
      height: WS_HEIGHT,
      fill: "white",
      selectable: false,
      hasControls: false,
      hoverCursor: "default",
      // The fill (a baked bitmap pattern) changes on every edit, so caching just
      // adds an extra full-size cache canvas + re-cache blit each frame.
      objectCaching: false,
      shadow: new fabric.Shadow({ color: "rgba(0,0,0,0.4)", blur: 20 }),
    })
    canvas.add(workspace)
    canvas.centerObject(workspace)
    workspace.setCoords()
    canvas.clipPath = workspace
    objectsRef.current.workspace = workspace

    const refRegion = new fabric.Rect({
      left: 0,
      top: 0,
      originX: "left",
      originY: "top",
      width: 100,
      height: 40,
      fill: "rgba(0,0,0,0.001)",
      selectable: true,
      hasControls: false,
      hasBorders: true,
      borderColor: "#f59e0b",
      borderDashArray: [6, 3],
      lockMovementX: true,
      lockMovementY: true,
      evented: true,
      objectCaching: false,
    })
    canvas.add(refRegion)
    objectsRef.current.referenceRegion = refRegion

    const verseRegion = new fabric.Rect({
      left: 0,
      top: 0,
      originX: "left",
      originY: "top",
      width: 100,
      height: 200,
      fill: "rgba(0,0,0,0.001)",
      selectable: true,
      hasControls: false,
      hasBorders: true,
      borderColor: "#f59e0b",
      borderDashArray: [6, 3],
      lockMovementX: true,
      lockMovementY: true,
      evented: true,
      objectCaching: false,
    })
    canvas.add(verseRegion)
    objectsRef.current.verseRegion = verseRegion

    // Selection events (verse / reference regions or an overlay handle).
    const onSelect = (e: { selected?: fabric.Object[] }) => {
      const obj = e.selected?.[0] as OverlayHandle | undefined
      if (!obj) return
      if (obj === objectsRef.current.referenceRegion) {
        useBroadcastStore.getState().setSelectedElement("reference")
      } else if (obj === objectsRef.current.verseRegion) {
        useBroadcastStore.getState().setSelectedElement("verse")
      } else if (obj.overlayId) {
        useBroadcastStore.getState().setSelectedElement({ overlayId: obj.overlayId })
      }
    }
    canvas.on("selection:created", onSelect)
    canvas.on("selection:updated", onSelect)
    canvas.on("selection:cleared", () => {
      useBroadcastStore.getState().setSelectedElement(null)
    })

    // Live, store-free re-bake of just the workspace bitmap while dragging — paints
    // the overlay at the handle's current geometry without touching Zustand (no
    // panel re-renders, no IPC emit, no per-frame canvas allocation → smooth).
    const bakeDrag = (overlayId: string, geom: ReturnType<typeof readHandleGeometry>) => {
      const ws = objectsRef.current.workspace
      const base = latestThemeRef.current
      if (!ws || !base) return
      const overlays = (base.overlays ?? []).map((o) =>
        o.id === overlayId ? ({ ...o, ...geom } as ThemeOverlay) : o
      )
      const { bitmap } = renderThemeBitmap({ ...base, overlays }, imageCacheRef.current)
      ws.set({ fill: new fabric.Pattern({ source: bitmap, repeat: "no-repeat" }) })
      canvas.renderAll() // synchronous so the reused offscreen is consumed before the next bake
    }

    // During a gesture: re-bake live (cheap). On release: commit once to the store.
    const onOverlayTransform = (e: { target?: fabric.Object }, final: boolean) => {
      const obj = e.target as OverlayHandle | undefined
      const ws = objectsRef.current.workspace
      if (!obj?.overlayId || !ws) return
      const geom = readHandleGeometry(obj, ws)
      if (final) {
        draggingOverlayIdRef.current = null
        useBroadcastStore.getState().updateOverlay(obj.overlayId, geom)
      } else {
        draggingOverlayIdRef.current = obj.overlayId
        bakeDrag(obj.overlayId, geom)
      }
    }
    canvas.on("object:moving", (e) => onOverlayTransform(e, false))
    canvas.on("object:scaling", (e) => onOverlayTransform(e, false))
    canvas.on("object:rotating", (e) => onOverlayTransform(e, false))
    canvas.on("object:modified", (e) => onOverlayTransform(e, true))

    // Wheel: Ctrl/pinch → zoom to pointer; plain scroll → pan.
    canvas.on("mouse:wheel", (opt) => {
      const e = opt.e as WheelEvent
      e.preventDefault()
      e.stopPropagation()
      if (e.ctrlKey || e.metaKey) {
        let zoom = canvas.getZoom() * 0.999 ** e.deltaY
        zoom = Math.min(Math.max(zoom, 0.1), 3)
        canvas.zoomToPoint(new fabric.Point(e.offsetX, e.offsetY), zoom)
        setZoomLevel(Math.round(zoom * 100))
        resyncLatestTheme()
      } else {
        const vpt = canvas.viewportTransform
        vpt[4] -= e.deltaX
        vpt[5] -= e.deltaY
        canvas.setViewportTransform(vpt)
        canvas.requestRenderAll()
      }
    })

    // Alt-drag (or middle mouse) pans the canvas.
    let panning = false
    let lastPos = { x: 0, y: 0 }
    canvas.on("mouse:down", (opt) => {
      const e = opt.e as MouseEvent
      if (e.altKey || e.button === 1) {
        panning = true
        canvas.selection = false
        canvas.setCursor("grabbing")
        lastPos = { x: e.clientX, y: e.clientY }
      }
    })
    canvas.on("mouse:move", (opt) => {
      if (!panning) return
      const e = opt.e as MouseEvent
      const vpt = canvas.viewportTransform
      vpt[4] += e.clientX - lastPos.x
      vpt[5] += e.clientY - lastPos.y
      canvas.requestRenderAll()
      lastPos = { x: e.clientX, y: e.clientY }
    })
    canvas.on("mouse:up", () => {
      if (!panning) return
      panning = false
      canvas.selection = true
    })

    fabricRef.current = canvas

    // Auto-zoom after a tick (canvas needs to be in DOM)
    requestAnimationFrame(() => {
      autoZoom()
      syncOverlayHandles()
    })

    // ResizeObserver for auto-zoom on container resize
    const observer = new ResizeObserver(() => autoZoom())
    observer.observe(containerRef.current)

    return () => {
      observer.disconnect()
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
      void canvas.dispose()
      fabricRef.current = null
      objectsRef.current = { workspace: null, referenceRegion: null, verseRegion: null }
      overlayHandles.clear()
    }
  }, [editingThemeId, autoZoom, resyncLatestTheme, syncOverlayHandles])

  // Sync draft theme to the existing Fabric objects (throttled to 1 per frame)
  useEffect(() => {
    const canvas = fabricRef.current
    if (!canvas || !draftTheme) return
    latestThemeRef.current = draftTheme

    if (rafIdRef.current) return // already scheduled
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null
      const latest = latestThemeRef.current
      const latestCanvas = fabricRef.current
      if (!latest || !latestCanvas) return
      void syncThemeToCanvas(
        latest,
        objectsRef,
        latestCanvas,
        imageCacheRef.current,
        imageRequestsRef.current,
        () => {
          const current = latestThemeRef.current
          const currentCanvas = fabricRef.current
          if (!current || !currentCanvas) return
          void syncThemeToCanvas(
            current,
            objectsRef,
            currentCanvas,
            imageCacheRef.current,
            imageRequestsRef.current
          )
        }
      )
    })
  }, [draftTheme])

  useEffect(() => {
    const refRegion = objectsRef.current.referenceRegion
    const verseRegion = objectsRef.current.verseRegion
    if (!refRegion || !verseRegion) return
    refRegion.set({ strokeWidth: selectedElement === "reference" ? 1 : 0 })
    verseRegion.set({ strokeWidth: selectedElement === "verse" ? 1 : 0 })
    fabricRef.current?.requestRenderAll()
  }, [selectedElement])

  const zoomIn = useCallback(() => {
    const canvas = fabricRef.current
    if (!canvas) return
    const newZoom = Math.min(canvas.getZoom() * 1.1, 3)
    canvas.setZoom(newZoom)
    canvas.requestRenderAll()
    resyncLatestTheme()
    setZoomLevel(Math.round(newZoom * 100))
  }, [resyncLatestTheme])

  const zoomOut = useCallback(() => {
    const canvas = fabricRef.current
    if (!canvas) return
    const newZoom = Math.max(canvas.getZoom() * 0.9, 0.1)
    canvas.setZoom(newZoom)
    canvas.requestRenderAll()
    resyncLatestTheme()
    setZoomLevel(Math.round(newZoom * 100))
  }, [resyncLatestTheme])

  // Toggle a faint reference grid aligned to the (centered) workspace rect.
  const toggleGrid = useCallback(() => {
    const canvas = fabricRef.current
    const workspace = objectsRef.current.workspace
    if (!canvas) return
    if (gridRef.current.length > 0) {
      gridRef.current.forEach((l) => canvas.remove(l))
      gridRef.current = []
      setShowGrid(false)
    } else if (workspace) {
      const step = 120
      const opts = { stroke: "rgba(255,255,255,0.12)", selectable: false, evented: false } as const
      // The workspace is centered on the canvas, so offset the lines by its top-left.
      const ox = workspace.left ?? 0
      const oy = workspace.top ?? 0
      const lines: fabric.Line[] = []
      for (let x = 0; x <= WS_WIDTH; x += step) {
        lines.push(new fabric.Line([ox + x, oy, ox + x, oy + WS_HEIGHT], opts))
      }
      for (let y = 0; y <= WS_HEIGHT; y += step) {
        lines.push(new fabric.Line([ox, oy + y, ox + WS_WIDTH, oy + y], opts))
      }
      lines.forEach((l) => canvas.add(l))
      gridRef.current = lines
      setShowGrid(true)
    }
    canvas.requestRenderAll()
  }, [])

  // The arrow is the select tool — clicking it clears the current selection.
  const clearSelection = useCallback(() => {
    const canvas = fabricRef.current
    if (!canvas) return
    canvas.discardActiveObject()
    canvas.requestRenderAll()
    useBroadcastStore.getState().setSelectedElement(null)
  }, [])

  const elementLabel =
    selectedElement === "verse" ? "verse"
      : selectedElement === "reference" ? "reference"
        : selectedElement ? "overlay"
          : "none"
  const overlaySelected = !!selectedOverlayId(selectedElement)

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border/40 px-3" style={{ background: "#18181b" }}>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={clearSelection}
          title="Select / deselect"
          className="text-foreground"
        >
          <MousePointer2Icon className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          onClick={toggleGrid}
          title="Toggle grid"
          className={cn(
            "gap-1.5 text-[0.625rem]",
            showGrid ? "text-glacier-400" : "text-muted-foreground",
          )}
        >
          <Grid3X3Icon className="size-3" />
          Grid
        </Button>

        <div className="mx-1 h-5 w-px bg-border/40" />
        <Button variant="ghost" size="icon-xs" title="Add rectangle" onClick={() => useBroadcastStore.getState().addOverlay("rect")} className="text-muted-foreground hover:text-foreground">
          <SquareIcon className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon-xs" title="Add ellipse" onClick={() => useBroadcastStore.getState().addOverlay("ellipse")} className="text-muted-foreground hover:text-foreground">
          <CircleIcon className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon-xs" title="Add line" onClick={() => useBroadcastStore.getState().addOverlay("line")} className="text-muted-foreground hover:text-foreground">
          <MinusIcon className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon-xs" title="Add image" onClick={() => imageInputRef.current?.click()} className="text-muted-foreground hover:text-foreground">
          <ImageIcon className="size-3.5" />
        </Button>
        {overlaySelected && (
          <Button
            variant="ghost"
            size="icon-xs"
            title="Delete element"
            onClick={() => {
              const id = selectedOverlayId(useBroadcastStore.getState().selectedElement)
              if (id) useBroadcastStore.getState().deleteOverlay(id)
            }}
            className="text-muted-foreground hover:text-red-400"
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        )}

        <div className="flex-1" />
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground">
          <SearchIcon className="size-3.5" />
        </Button>
        <span className="min-w-12 text-center text-[0.625rem] font-medium tabular-nums text-muted-foreground">
          {zoomLevel}%
        </span>
        <Button variant="ghost" size="icon-xs" onClick={zoomOut} className="text-muted-foreground">
          <MinusIcon className="size-3" />
        </Button>
        <Button variant="ghost" size="icon-xs" onClick={zoomIn} className="text-muted-foreground">
          <PlusIcon className="size-3" />
        </Button>
        <Button variant="ghost" size="icon-xs" onClick={autoZoom} className="text-muted-foreground">
          <MaximizeIcon className="size-3.5" />
        </Button>
      </div>

      {/* Canvas container */}
      <div ref={containerRef} className="relative min-h-0 flex-1">
        <canvas ref={canvasElRef} />
        {!draftTheme && (
          <div className="absolute inset-0 flex items-center justify-center" style={{ background: "#18181b" }}>
            <p className="text-xs text-muted-foreground">Select a theme to begin editing</p>
          </div>
        )}
      </div>

      {/* Status bar */}
      <div className="flex h-8 shrink-0 items-center border-t border-border/40 px-3 text-[0.5625rem] text-muted-foreground/70" style={{ background: "#18181b" }}>
        <span>Output: {WS_WIDTH} × {WS_HEIGHT}px</span>
        <span className="mx-2">·</span>
        <span>Zoom: {zoomLevel}%</span>
        <span className="mx-2">·</span>
        <span>Scroll to pan, pinch/Ctrl+scroll to zoom</span>
        <span className="mx-2">·</span>
        <span>
          {selectedElement ? (
            <>Editing: <span className="font-medium text-primary">{elementLabel}</span></>
          ) : (
            "Click frame to select"
          )}
        </span>
      </div>

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => useBroadcastStore.getState().addOverlay("image", String(reader.result))
          reader.readAsDataURL(file)
          e.target.value = ""
        }}
      />
    </div>
  )
}

/** Sync BroadcastTheme properties to existing Fabric objects */
async function syncThemeToCanvas(
  theme: BroadcastTheme,
  objectsRef: React.MutableRefObject<{
    workspace: fabric.Rect | null
    referenceRegion: fabric.Rect | null
    verseRegion: fabric.Rect | null
  }>,
  canvas: fabric.Canvas,
  imageCache: Map<string, HTMLImageElement>,
  imageRequests: Map<string, Promise<HTMLImageElement>>,
  onImageReady?: () => void
) {
  const ws = objectsRef.current.workspace
  const refRegion = objectsRef.current.referenceRegion
  const verseRegion = objectsRef.current.verseRegion
  if (!ws || !refRegion || !verseRegion) return

  if (theme.background.type === "image" && theme.background.image?.url) {
    const img = imageCache.get(theme.background.image.url)
    if (!img) {
      ensureImage(
        theme.background.image.url,
        imageCache,
        imageRequests,
        onImageReady
      )
    }
  }

  const { bitmap, metrics } = renderThemeBitmap(theme, imageCache)
  ws.set({
    fill: new fabric.Pattern({
      source: bitmap,
      repeat: "no-repeat",
    }),
  })

  if (!metrics) return
  const referenceRect = metrics.referenceRect
  const verseRect = metrics.verseRect
  if (!referenceRect || !verseRect) return

  ws.setCoords()
  const wsTopLeft = ws.getPointByOrigin("left", "top")
  const tightenedRects = tightenTextHitRects(referenceRect, verseRect, theme)
  const mappedReferenceRect = mapLocalRectToWorkspaceRect(tightenedRects.referenceRect, wsTopLeft)
  const mappedVerseRect = mapLocalRectToWorkspaceRect(tightenedRects.verseRect, wsTopLeft)

  refRegion.set({
    originX: "left",
    originY: "top",
    width: Math.max(24, mappedReferenceRect.width),
    height: Math.max(20, mappedReferenceRect.height),
  })
  refRegion.setPositionByOrigin(
    new fabric.Point(mappedReferenceRect.x, mappedReferenceRect.y),
    "left",
    "top"
  )
  verseRegion.set({
    originX: "left",
    originY: "top",
    width: Math.max(24, mappedVerseRect.width),
    height: Math.max(24, mappedVerseRect.height),
  })
  verseRegion.setPositionByOrigin(
    new fabric.Point(mappedVerseRect.x, mappedVerseRect.y),
    "left",
    "top"
  )
  canvas.bringObjectToFront(verseRegion)
  canvas.bringObjectToFront(refRegion)

  // Overlay handles must sit ABOVE the text regions, or the (centered) verse
  // region swallows clicks on overlays — making them un-selectable/movable.
  for (const obj of canvas.getObjects()) {
    if ((obj as OverlayHandle).overlayId) canvas.bringObjectToFront(obj)
  }

  const selected = useBroadcastStore.getState().selectedElement
  refRegion.set({ strokeWidth: selected === "reference" ? 1 : 0 })
  verseRegion.set({ strokeWidth: selected === "verse" ? 1 : 0 })
  refRegion.setCoords()
  verseRegion.setCoords()

  canvas.requestRenderAll()
}

function mapLocalRectToWorkspaceRect(
  localRect: { x: number; y: number; width: number; height: number },
  wsTopLeft: fabric.Point
) {
  const clampedWidth = clamp(localRect.width, 0, WS_WIDTH)
  const clampedHeight = clamp(localRect.height, 0, WS_HEIGHT)
  const localX = clamp(localRect.x, 0, Math.max(0, WS_WIDTH - clampedWidth))
  const localY = clamp(localRect.y, 0, Math.max(0, WS_HEIGHT - clampedHeight))

  return {
    x: wsTopLeft.x + localX,
    y: wsTopLeft.y + localY,
    width: clampedWidth,
    height: clampedHeight,
  }
}

function tightenTextHitRects(
  referenceRect: { x: number; y: number; width: number; height: number },
  verseRect: { x: number; y: number; width: number; height: number },
  theme: BroadcastTheme
) {
  const refFont = Math.max(1, theme.reference.fontSize)
  const verseFont = Math.max(1, theme.verseText.fontSize)
  const verseExtraLeading = Math.max(0, theme.verseText.lineHeight - 1) * verseFont
  const referenceGap = Math.max(0, theme.layout.referenceGap ?? 0)
  const refPadX = Math.max(6, refFont * 0.25)
  const refPadTop = Math.max(2, refFont * 0.2)
  const refPadBottom = Math.max(0, refFont * 0)

  // Renderer rects include spacing blocks; trim to closer glyph hit areas for designer selection.
  const referenceTight = {
    x: referenceRect.x - refPadX,
    y: referenceRect.y + refFont * 0.22 - refPadTop,
    width: referenceRect.width + refPadX * 2,
    height: Math.max(refFont * 1.05, referenceRect.height - refFont * 0.42) + refPadTop + refPadBottom,
  }
  const verseTight = {
    x: verseRect.x,
    y: verseRect.y + verseFont * 0.12,
    width: verseRect.width,
    height: Math.max(verseFont, verseRect.height - verseExtraLeading - verseFont * 0.1),
  }

  if (theme.reference.position === "above") {
    const minVerseY = referenceTight.y + referenceTight.height + referenceGap
    verseTight.y = Math.max(verseTight.y, minVerseY)
  } else if (theme.reference.position === "below") {
    const minRefY = verseTight.y + verseTight.height + referenceGap
    referenceTight.y = Math.max(referenceTight.y, minRefY)
  }

  return {
    referenceRect: referenceTight,
    verseRect: verseTight,
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function ensureImage(
  url: string,
  cache: Map<string, HTMLImageElement>,
  pending: Map<string, Promise<HTMLImageElement>>,
  onReady?: () => void
) {
  if (cache.has(url) || pending.has(url)) return
  const request = loadImage(url)
    .then((img) => {
      cache.set(url, img)
      onReady?.()
      return img
    })
    .catch((error) => {
      console.warn("[theme-designer] failed to load background image", { url: url.slice(0, 100), error })
      throw error
    })
    .finally(() => {
      pending.delete(url)
    })
  pending.set(url, request)
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`))
    img.src = url
  })
}

// One reusable offscreen canvas for every bake. Re-allocating a 1920×1080 canvas
// per frame (≈8 MB) during a drag thrashes the GC and is the main source of jank.
let sharedOffscreen: HTMLCanvasElement | null = null

function renderThemeBitmap(
  theme: BroadcastTheme,
  imageCache: Map<string, HTMLImageElement>
): { bitmap: HTMLCanvasElement; metrics: ReturnType<typeof renderVerse> } {
  const offscreen = sharedOffscreen ?? (sharedOffscreen = document.createElement("canvas"))
  if (offscreen.width !== WS_WIDTH) offscreen.width = WS_WIDTH
  if (offscreen.height !== WS_HEIGHT) offscreen.height = WS_HEIGHT
  const ctx = offscreen.getContext("2d")
  if (!ctx) return { bitmap: offscreen, metrics: null }
  ctx.clearRect(0, 0, WS_WIDTH, WS_HEIGHT)

  const sample =
    useBroadcastStore.getState().designerTab === "song" ? DESIGNER_SAMPLE_SONG : DESIGNER_SAMPLE_VERSE
  const metrics = renderVerse(ctx, theme, sample, { imageCache })
  return { bitmap: offscreen, metrics }
}
