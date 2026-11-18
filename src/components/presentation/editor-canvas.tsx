import { useRef, useState, useEffect, useMemo, useCallback } from "react"
import Moveable, {
  type OnDrag,
  type OnDragStart,
  type OnDragGroup,
  type OnDragGroupStart,
  type OnResize,
  type OnResizeStart,
  type OnRotate,
  type OnRotateStart,
} from "react-moveable"
import Selecto, { type OnSelectEnd } from "react-selecto"
import { MinusIcon, PlusIcon, MaximizeIcon } from "lucide-react"
import { usePresentationStore } from "@/stores/presentation-store"
import { ElementContent, SlideBackgroundVideo, SlideView } from "@/components/presentation/slide-view"
import { RichTextEditor } from "@/components/presentation/rich-text-editor"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { SLIDE_W, SLIDE_H, type Slide } from "@/types/presentation"

const PAD = 32

type Frame = { x: number; y: number; w: number; h: number; rot: number }

function eidOf(el: EventTarget | null): string | undefined {
  return (el as HTMLElement | null)?.dataset?.eid
}

/**
 * Interactive slide-editing surface. Renders the actual element visuals
 * (`ElementContent`, shared with `SlideView` → WYSIWYG) inside a CSS-scaled
 * 1920×1080 stage, and lets `react-moveable` transform the real nodes during a
 * gesture (smooth/natural). Geometry is committed to the model on gesture end.
 */
export function EditorCanvas() {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const slide = draft?.slides.find((s) => s.id === activeSlideId) ?? null
  // What the canvas edits: the master (master mode) or the active slide.
  const editing =
    masterMode && draft
      ? { background: draft.master.background, elements: draft.master.elements }
      : slide

  // Transient build preview: what AIRS (master flattened in) plays its element
  // builds over the editing surface, then auto-dismisses.
  const buildPreviewing = usePresentationStore((s) => s.buildPreviewing)
  const buildPreviewToken = usePresentationStore((s) => s.buildPreviewToken)
  const previewSlide: Slide | null = useMemo(() => {
    if (!buildPreviewing || !draft) return null
    if (masterMode)
      return {
        id: "master-preview",
        background: draft.master.background,
        elements: draft.master.elements,
      }
    return slide ? flattenForDisplay(slide, draft.master) : null
  }, [buildPreviewing, draft, masterMode, slide])

  const containerRef = useRef<HTMLDivElement>(null)
  const moveableRef = useRef<Moveable>(null)
  const selectoRef = useRef<Selecto>(null)
  const targets = useRef<Map<string, HTMLDivElement>>(new Map())
  const frames = useRef<Map<string, Frame>>(new Map())
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [shiftKey, setShiftKey] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  // Latest view params for the (once-attached) native wheel listener.
  const viewRef = useRef({ fitK: 0, zoom: 1, pan: { x: 0, y: 0 }, box: { w: 0, h: 0 } })
  const panDragRef = useRef<{ x: number; y: number } | null>(null)
  const elementsLen = editing?.elements.length ?? 0

  // Hold Shift → uniform (aspect-locked) resize + rotation snapped to 15°.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftKey(true)
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftKey(false)
    }
    window.addEventListener("keydown", down)
    window.addEventListener("keyup", up)
    return () => {
      window.removeEventListener("keydown", down)
      window.removeEventListener("keyup", up)
    }
  }, [])

  useEffect(() => {
    const node = containerRef.current
    if (!node) return
    const ro = new ResizeObserver((e) => {
      const r = e[0].contentRect
      setBox({ w: r.width, h: r.height })
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [])

  // Auto-fit scale, then the user's zoom on top of it.
  const fitK =
    box.w > 0 && box.h > 0
      ? Math.min((box.w - PAD * 2) / SLIDE_W, (box.h - PAD * 2) / SLIDE_H)
      : 0
  const k = fitK * zoom
  const screenW = SLIDE_W * k
  const screenH = SLIDE_H * k
  viewRef.current = { fitK, zoom, pan, box }

  const fitView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  // Position the stage by absolute left/top (centered + panned). Using left/top
  // rather than a CSS transform keeps react-moveable's coordinate math correct —
  // the only transform in the target's ancestor chain stays the `scale(k)` it
  // already accounts for.
  const stageLeft = box.w / 2 - screenW / 2 + pan.x
  const stageTop = box.h / 2 - screenH / 2 + pan.y

  const single = selectedIds.length === 1
  const selectedNodes = useMemo(
    () =>
      selectedIds
        .map((id) => targets.current.get(id))
        .filter((n): n is HTMLDivElement => !!n),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedIds, tick, elementsLen],
  )

  useEffect(() => {
    setTick((t) => t + 1)
  }, [selectedIds, elementsLen, activeSlideId, masterMode])

  // Reposition moveable's control box after layout/selection/zoom/pan changes.
  useEffect(() => {
    moveableRef.current?.updateRect()
  }, [tick, k, pan])

  // Native wheel (non-passive so we can preventDefault): Ctrl/pinch → zoom to
  // cursor; plain scroll → pan. Reads the latest view params from a ref.
  useEffect(() => {
    const node = containerRef.current
    if (!node) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const v = viewRef.current
      if (v.fitK <= 0) return
      if (e.ctrlKey || e.metaKey) {
        const rect = node.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        const oldK = v.fitK * v.zoom
        const stageLeft = v.box.w / 2 - (SLIDE_W * oldK) / 2 + v.pan.x
        const stageTop = v.box.h / 2 - (SLIDE_H * oldK) / 2 + v.pan.y
        const dpx = (mx - stageLeft) / oldK
        const dpy = (my - stageTop) / oldK
        const newZoom = Math.min(Math.max(v.zoom * (e.deltaY < 0 ? 1.1 : 0.9), 0.2), 6)
        const newK = v.fitK * newZoom
        setZoom(newZoom)
        setPan({
          x: mx - v.box.w / 2 + newK * (SLIDE_W / 2 - dpx),
          y: my - v.box.h / 2 + newK * (SLIDE_H / 2 - dpy),
        })
      } else {
        setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }))
      }
    }
    node.addEventListener("wheel", onWheel, { passive: false })
    return () => node.removeEventListener("wheel", onWheel)
  }, [])

  // Middle-mouse drag pans (no conflict with left-button marquee select).
  const onPanMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 1) return
    e.preventDefault()
    panDragRef.current = { x: e.clientX, y: e.clientY }
    const onMove = (ev: MouseEvent) => {
      const start = panDragRef.current
      if (!start) return
      setPan((p) => ({ x: p.x + ev.clientX - start.x, y: p.y + ev.clientY - start.y }))
      panDragRef.current = { x: ev.clientX, y: ev.clientY }
    }
    const onUp = () => {
      panDragRef.current = null
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  const captureFrames = useCallback(() => {
    frames.current.clear()
    const s = usePresentationStore.getState()
    if (!s.draft) return
    // In master mode the editable elements live on the master, not the slide.
    const els = s.masterMode
      ? s.draft.master.elements
      : (s.draft.slides.find((x) => x.id === s.activeSlideId)?.elements ?? [])
    els.forEach((e) => {
      if (s.selectedIds.includes(e.id)) {
        frames.current.set(e.id, { x: e.x, y: e.y, w: e.w, h: e.h, rot: e.rotation })
      }
    })
  }, [])

  const begin = useCallback(() => {
    usePresentationStore.getState().snapshot()
    captureFrames()
  }, [captureFrames])

  const applyFrame = (target: HTMLElement | SVGElement, f: Frame) => {
    const t = target as HTMLElement
    t.style.width = `${f.w}px`
    t.style.height = `${f.h}px`
    t.style.transform = `translate(${f.x}px, ${f.y}px) rotate(${f.rot}deg)`
  }

  const commit = () => {
    const update = usePresentationStore.getState().updateElement
    frames.current.forEach((f, id) => {
      update(
        id,
        {
          x: Math.round(f.x),
          y: Math.round(f.y),
          w: Math.max(8, Math.round(f.w)),
          h: Math.max(8, Math.round(f.h)),
          rotation: Math.round(f.rot),
        },
        false,
      )
    })
    requestAnimationFrame(() => moveableRef.current?.updateRect())
  }

  return (
    <div
      ref={containerRef}
      onMouseDown={onPanMouseDown}
      className="relative min-h-0 flex-1 overflow-hidden bg-neutral-900"
    >
      {k > 0 && editing && (
        <div
          className="absolute shadow-2xl"
          style={{ left: stageLeft, top: stageTop, width: screenW, height: screenH }}
        >
          <div
            className="selecto-area"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: SLIDE_W,
              height: SLIDE_H,
              transform: `scale(${k})`,
              transformOrigin: "top left",
              ...slideBackgroundStyle(editing.background),
            }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) usePresentationStore.getState().setSelection([])
            }}
          >
            {/* Motion background: a CSS background can't play video, so render the
                same <video> SlideView uses (behind elements, non-interactive). */}
            {editing.background.type === "video" && editing.background.video && (
              <SlideBackgroundVideo video={editing.background.video} />
            )}

            {/* Master overlay (non-interactive) shown behind a regular slide's content. */}
            {!masterMode && draft && draft.master.elements.length > 0 && (
              <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 0 }}>
                {[...draft.master.elements]
                  .sort((a, b) => a.zIndex - b.zIndex)
                  .map((el) => (
                    <div
                      key={el.id}
                      style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        width: el.w,
                        height: el.h,
                        transform: `translate(${el.x}px, ${el.y}px) rotate(${el.rotation}deg)`,
                        opacity: el.opacity,
                        zIndex: el.zIndex,
                        overflow: el.type === "image" || el.type === "video" ? "hidden" : undefined,
                      }}
                    >
                      <ElementContent el={el} />
                    </div>
                  ))}
              </div>
            )}

            {[...editing.elements]
              .sort((a, b) => a.zIndex - b.zIndex)
              .map((el) => (
                <div
                  key={el.id}
                  data-eid={el.id}
                  ref={(n) => {
                    if (n) targets.current.set(el.id, n)
                    else targets.current.delete(el.id)
                  }}
                  className="pe-target"
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: el.w,
                    height: el.h,
                    transform: `translate(${el.x}px, ${el.y}px) rotate(${el.rotation}deg)`,
                    opacity: el.opacity,
                    zIndex: el.zIndex,
                    overflow: el.type === "image" ? "hidden" : undefined,
                    cursor: "move",
                  }}
                  onDoubleClick={() => {
                    if (el.type === "text") {
                      usePresentationStore.getState().snapshot()
                      setEditingTextId(el.id)
                    }
                  }}
                >
                  {editingTextId !== el.id && <ElementContent el={el} />}
                </div>
              ))}

            {editingTextId &&
              (() => {
                const el = editing.elements.find((e) => e.id === editingTextId)
                if (!el || el.type !== "text") return null
                return (
                  <RichTextEditor
                    el={el}
                    scale={k}
                    // Live: each input serializes runs back to the model (one undo
                    // entry was taken on entering edit), preserving mixed styling.
                    onChange={(paragraphs) =>
                      usePresentationStore
                        .getState()
                        .updateElement(editingTextId, { paragraphs }, false)
                    }
                    onExit={() => setEditingTextId(null)}
                  />
                )
              })()}

            {/* Transient build preview: the on-air render (with master) playing
                its builds over a black backdrop; non-interactive, auto-dismissed. */}
            {buildPreviewing && previewSlide && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 1000,
                  background: "#000",
                  pointerEvents: "none",
                }}
              >
                <SlideView
                  key={buildPreviewToken}
                  slide={previewSlide}
                  animateBuilds
                  buildDelaySeconds={0.15}
                />
              </div>
            )}
          </div>

          {!editingTextId && !buildPreviewing && (
            <>
              <Moveable
                ref={moveableRef}
                target={selectedNodes}
                draggable
                resizable={single}
                rotatable={single}
                keepRatio={shiftKey}
                snappable
                snapThreshold={6}
                origin={false}
                throttleDrag={0}
                throttleResize={0}
                throttleRotate={shiftKey ? 15 : 0}
                onDragStart={(e: OnDragStart) => {
                  begin()
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (f) e.set([f.x, f.y])
                }}
                onDrag={(e: OnDrag) => {
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (!f) return
                  f.x = e.beforeTranslate[0]
                  f.y = e.beforeTranslate[1]
                  applyFrame(e.target, f)
                }}
                onDragEnd={commit}
                onResizeStart={(e: OnResizeStart) => {
                  begin()
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (f && e.dragStart) (e.dragStart as OnDragStart).set([f.x, f.y])
                }}
                onResize={(e: OnResize) => {
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (!f) return
                  f.w = e.width
                  f.h = e.height
                  if (e.drag) {
                    f.x = e.drag.beforeTranslate[0]
                    f.y = e.drag.beforeTranslate[1]
                  }
                  applyFrame(e.target, f)
                }}
                onResizeEnd={commit}
                onRotateStart={(e: OnRotateStart) => {
                  begin()
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (f) e.set(f.rot)
                }}
                onRotate={(e: OnRotate) => {
                  const f = frames.current.get(eidOf(e.target) ?? "")
                  if (!f) return
                  f.rot = e.beforeRotate
                  applyFrame(e.target, f)
                }}
                onRotateEnd={commit}
                onDragGroupStart={(e: OnDragGroupStart) => {
                  begin()
                  e.events.forEach((ev) => {
                    const f = frames.current.get(eidOf(ev.target) ?? "")
                    if (f) ev.set([f.x, f.y])
                  })
                }}
                onDragGroup={(e: OnDragGroup) => {
                  e.events.forEach((ev) => {
                    const f = frames.current.get(eidOf(ev.target) ?? "")
                    if (!f) return
                    f.x = ev.beforeTranslate[0]
                    f.y = ev.beforeTranslate[1]
                    applyFrame(ev.target, f)
                  })
                }}
                onDragGroupEnd={commit}
                onClickGroup={(e) => {
                  selectoRef.current?.clickTarget(e.inputEvent, e.inputTarget)
                }}
              />
              <Selecto
                ref={selectoRef}
                dragContainer={".selecto-area"}
                selectableTargets={[".pe-target"]}
                hitRate={0}
                selectByClick
                selectFromInside={false}
                toggleContinueSelect={"shift"}
                onDragStart={(e) => {
                  const t = e.inputEvent.target as HTMLElement
                  const mv = moveableRef.current
                  if (mv?.isMoveableElement(t) || selectedNodes.some((n) => n === t || n.contains(t))) {
                    e.stop()
                  }
                }}
                onSelectEnd={(e: OnSelectEnd) => {
                  const ids = e.selected
                    .map((el) => (el as HTMLElement).dataset.eid)
                    .filter((x): x is string => !!x)
                  usePresentationStore.getState().setSelection(ids)
                  if (e.isDragStart) {
                    const mv = moveableRef.current
                    e.inputEvent.preventDefault()
                    mv?.waitToChangeTarget().then(() => {
                      mv.dragStart(e.inputEvent)
                    })
                  }
                }}
              />
            </>
          )}
        </div>
      )}

      {/* Zoom / fit controls */}
      {fitK > 0 && (
        <div className="absolute bottom-3 right-3 z-10 flex items-center gap-0.5 rounded-md border border-border/50 bg-neutral-800/90 p-0.5 text-neutral-200 shadow-lg">
          <button
            onClick={() => setZoom((z) => Math.max(z * 0.9, 0.2))}
            title="Zoom out"
            className="flex size-6 items-center justify-center rounded hover:bg-neutral-700"
          >
            <MinusIcon className="size-3.5" />
          </button>
          <span className="min-w-11 text-center text-[0.625rem] font-medium tabular-nums">
            {Math.round(k * 100)}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(z * 1.1, 6))}
            title="Zoom in"
            className="flex size-6 items-center justify-center rounded hover:bg-neutral-700"
          >
            <PlusIcon className="size-3.5" />
          </button>
          <button
            onClick={fitView}
            title="Fit to screen"
            className="flex size-6 items-center justify-center rounded hover:bg-neutral-700"
          >
            <MaximizeIcon className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
