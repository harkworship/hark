/**
 * The Slides canvas. It draws the slide with the same `ElementContent` the
 * output uses, inside a 1920×1080 layer scaled to the stage. Gestures write
 * straight to the DOM and reach the store once, when the pointer lifts, so a
 * drag costs no React renders and is one undo step.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { usePresentationStore } from "@/stores/presentation-store"
import { ElementContent } from "@/components/presentation/element-content"
import { SlideBackgroundVideo, SlideView } from "@/components/presentation/slide-view"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { type Slide, type SlideElement } from "@/types/presentation"
import { bounds, type RotBox } from "../geometry"
import { StudioContextMenu, type MenuSpec } from "../shell"
import { act, currentElements, editText, select, SLIDE } from "./actions"
import { focusLost } from "../focus"
import {
  boxOf,
  startMarquee,
  startMove,
  startResize,
  startRotate,
  type CanvasView,
  type Gesture,
} from "./canvas-gestures"
import { onCanvasKey } from "./canvas-keys"
import { SelectionFrame } from "./selection-frame"
import { elementMenu, emptyMenu } from "./menus"
import { elementLabel, withGroups } from "./ops"
import { studioUi, useStudioUi } from "./studio-ui"
import { EdgeGuide } from "@/components/ui/edge-guide"
import { TextEditor } from "./text-editor"
import { CropLayer } from "./crop-layer"
import { setSlideSampler } from "../dropper"
import { sampleSlide } from "./sample"
import { sampleElements } from "@/lib/summary-theme"
import { sampleFill } from "@/lib/summary-samples"
import { useLiveSample } from "../pres-theme/use-live-sample"

/** Room around the page when it fits the stage, in screen pixels. */
const PAD = 40
/** The stage's size, measured, and how big that makes the page on it. */
function useStage(slideSize: { w: number; h: number }, zoom: number | null) {
  // Measured by an observer that lives as long as the stage node.
  const [size, setSize] = useState({ w: 0, h: 0 })
  const stageRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry!.contentRect
        setSize({ w: width, h: height })
        const fit = Math.min((width - PAD * 2) / slideSize.w, (height - PAD * 2) / slideSize.h)
        if (fit > 0) studioUi.set({ fitScale: fit })
      })
      ro.observe(node)
      // Ctrl and the wheel zoom, like everywhere else.
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        const ui = studioUi.get()
        const cur = ui.zoom ?? ui.fitScale
        const next = Math.min(2, Math.max(0.1, cur * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
        studioUi.set({ zoom: Math.round(next * 100) / 100 })
      }
      node.addEventListener("wheel", onWheel, { passive: false })
      return () => {
        ro.disconnect()
        node.removeEventListener("wheel", onWheel)
      }
    },
    [slideSize.w, slideSize.h],
  )

  const fit =
    size.w > 0
      ? Math.max(0.05, Math.min((size.w - PAD * 2) / slideSize.w, (size.h - PAD * 2) / slideSize.h))
      : 0
  const k = zoom ?? fit
  const pageW = slideSize.w * k
  const pageH = slideSize.h * k
  const sizerW = Math.max(size.w, pageW + PAD * 2)
  const sizerH = Math.max(size.h, pageH + PAD * 2)
  return { stageRef, k, pageW, pageH, sizerW, sizerH }
}

/** The slide as the canvas shows it: its items, the master's under it, and a preview or trial over it. */
function useShownSlide() {
  // Only the active slide and the master, so edits to other slides or the
  // title don't render the canvas.
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const slide = usePresentationStore(
    (s) => s.draft?.slides.find((x) => x.id === s.activeSlideId) ?? null,
  )
  const master = usePresentationStore((s) => s.draft?.master ?? null)
  const slideSize = usePresentationStore((s) => s.draft?.size ?? SLIDE)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const buildPreviewing = usePresentationStore((s) => s.buildPreviewing)
  const trial = useStudioUi((s) => s.templatePreview)

  const editing = masterMode && master ? master : slide
  // A summary theme shows its roles filled with the sample, with Off roles hidden.
  const summarySample = usePresentationStore(
    (s) => s.themeDraftKind === "summary" && s.themeEditingId !== null,
  )
  const sampleId = useStudioUi((s) => s.sample)
  const liveSample = useLiveSample()
  const elements = useMemo(() => {
    const list =
      summarySample && masterMode && master
        ? sampleElements(master, sampleFill(master, sampleId, liveSample).fill)
        : (editing?.elements ?? [])
    return [...list].filter((e) => !e.hidden).sort((a, b) => a.zIndex - b.zIndex)
  }, [editing?.elements, summarySample, masterMode, master, sampleId, liveSample])
  const masterEls = useMemo(
    () =>
      !masterMode && master
        ? [...master.elements].filter((e) => !e.hidden).sort((a, b) => a.zIndex - b.zIndex)
        : [],
    [master, masterMode],
  )
  const previewSlide: Slide | null = useMemo(() => {
    if (!buildPreviewing || !master) return null
    if (masterMode)
      return {
        id: "master-preview",
        background: master.background,
        elements: master.elements,
        size: slideSize,
      }
    return slide ? flattenForDisplay(slide, master, slideSize) : null
  }, [buildPreviewing, master, masterMode, slide, slideSize])
  // A template on trial shows over the slide. It is not in the deck.
  const trialSlide: Slide | null = useMemo(
    () =>
      trial && master && !masterMode && trial.slideId === activeSlideId
        ? flattenForDisplay({ id: trial.slideId, ...trial.content }, master, slideSize)
        : null,
    [trial, master, masterMode, activeSlideId, slideSize],
  )

  return { editing, slideSize, elements, masterEls, previewSlide, trialSlide }
}

export function SlidesCanvas() {
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const buildPreviewing = usePresentationStore((s) => s.buildPreviewing)
  const buildPreviewToken = usePresentationStore((s) => s.buildPreviewToken)
  const edgeGuide = useStudioUi((s) => s.edgeGuide)
  const zoom = useStudioUi((s) => s.zoom)
  const editingTextId = useStudioUi((s) => s.editingTextId)
  const crop = useStudioUi((s) => s.crop)
  const { editing, slideSize, elements, masterEls, previewSlide, trialSlide } = useShownSlide()

  // Pick from slide reads this page while the designer is open.
  useEffect(() => setSlideSampler(sampleSlide), [])

  const { stageRef, k, pageW, pageH, sizerW, sizerH } = useStage(slideSize, zoom)

  const pageRef = useRef<HTMLDivElement>(null)
  // The page appears once the stage is measured: as the studio opens, with
  // focus still on the button behind it that opened it, or after the grid or
  // a panel that held focus has gone. Focus that is lost or outside the
  // studio comes here.
  const attachPage = useCallback((node: HTMLDivElement | null) => {
    pageRef.current = node
    const outside = !document.activeElement?.closest("[data-studio-root]")
    if (node && (outside || focusLost())) node.focus({ preventScroll: true })
  }, [])
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const frameRef = useRef<HTMLDivElement>(null)
  const guideRef = useRef<HTMLDivElement>(null)
  const marqueeRef = useRef<HTMLDivElement>(null)
  const readoutRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture>(null)
  const view: CanvasView = {
    page: pageRef,
    nodes,
    frame: frameRef,
    guides: guideRef,
    marquee: marqueeRef,
    readout: readoutRef,
    gesture,
    k,
    slideSize,
    edgeGuide,
  }

  const selected = useMemo(
    () => elements.filter((e) => selectedIds.includes(e.id)),
    [elements, selectedIds],
  )
  const single = selected.length === 1 ? selected[0]! : null
  const frame: (RotBox & { multi: boolean }) | null = single
    ? { ...boxOf(single), multi: false }
    : selected.length > 1
      ? { ...bounds(selected.map(boxOf))!, rotation: 0, multi: true }
      : null

  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture.current || buildPreviewing || trialSlide) return
    const target = e.target as HTMLElement
    if (target.closest("[data-studio-handle]")) return
    if (studioUi.get().crop) {
      // Outside the crop frame does nothing, so a stray click can't lose the crop.
      return
    }
    pageRef.current?.focus({ preventScroll: true })
    const hit = target.closest<HTMLElement>("[data-eid]")?.dataset.eid
    if (e.button === 2) {
      if (hit && !usePresentationStore.getState().selectedIds.includes(hit)) select([hit])
      return
    }
    if (e.button !== 0) return
    if (!hit) {
      startMarquee(view, e)
      return
    }
    if (e.shiftKey) {
      const s = usePresentationStore.getState()
      const own = withGroups(currentElements(), [hit])
      const has = s.selectedIds.includes(hit)
      s.setSelection(
        has
          ? s.selectedIds.filter((x) => !own.includes(x))
          : [...new Set([...s.selectedIds, ...own])],
      )
      return
    }
    startMove(view, e, hit)
  }

  const onDoubleClick = (e: ReactMouseEvent) => {
    if (trialSlide) return
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-eid]")?.dataset.eid
    const el = id ? currentElements().find((x) => x.id === id) : null
    if (!el || el.locked) return
    if (el.type === "text") editText(el.id)
    if (el.type === "image") {
      act.startCrop()
    }
  }

  const spec = (): MenuSpec =>
    usePresentationStore.getState().selectedIds.length ? elementMenu() : emptyMenu()

  const cropEl = crop ? (elements.find((x) => x.id === crop.id) ?? null) : null
  const label = single
    ? elementLabel(single)
    : selected.length > 1
      ? `${selected.length} items`
      : "Nothing"

  if (!editing) return <div className="flex-1" />

  return (
    <StudioContextMenu spec={spec} onOpenChange={(o) => studioUi.set({ menuOpen: o })}>
      <div
        ref={stageRef}
        // A drag moves items or draws a box, so it never selects the slide's words.
        className="relative min-h-0 flex-1 overflow-auto select-none"
        onPointerDown={onStagePointerDown}
        onDoubleClick={onDoubleClick}
      >
        <div className="relative" style={{ width: sizerW, height: sizerH }}>
          {k > 0 && (
            <div
              ref={attachPage}
              data-studio-canvas
              data-pick-stage
              tabIndex={0}
              role="application"
              aria-roledescription="slide canvas"
              aria-label={`Slide canvas. ${elements.length} ${elements.length === 1 ? "item" : "items"}. Arrows move, Tab picks the next item, Enter edits.`}
              onKeyDown={(e) => onCanvasKey(e, { elements, selectedIds, single })}
              className="absolute rounded shadow-lifted outline-none focus-visible:shadow-focus"
              style={{
                left: (sizerW - pageW) / 2,
                top: (sizerH - pageH) / 2,
                width: pageW,
                height: pageH,
                touchAction: "none",
              }}
            >
              <div
                className="absolute top-0 left-0 overflow-hidden"
                style={{
                  width: slideSize.w,
                  height: slideSize.h,
                  transform: `scale(${k})`,
                  transformOrigin: "0 0",
                  ...slideBackgroundStyle(editing.background),
                  ["--ow" as string]: `${1.5 / k}px`,
                }}
              >
                {editing.background.type === "video" && editing.background.video && (
                  <SlideBackgroundVideo video={editing.background.video} videos="play" />
                )}
                {masterEls.map((el) => (
                  <div
                    key={el.id}
                    data-master-eid={el.id}
                    style={{ ...wrapperStyle(el), pointerEvents: "none" }}
                  >
                    <ElementContent el={el} videos="play" />
                  </div>
                ))}
                {elements.map((el) => {
                  const isSel = selectedIds.includes(el.id)
                  return (
                    <div
                      key={el.id}
                      data-eid={el.id}
                      ref={(n) => {
                        if (n) nodes.current.set(el.id, n)
                        else nodes.current.delete(el.id)
                      }}
                      className={
                        el.locked ? undefined : "hover:[outline:var(--ow)_solid_var(--color-chalk)]"
                      }
                      style={{
                        ...wrapperStyle(el),
                        cursor: el.locked ? "default" : "move",
                        visibility:
                          el.id === editingTextId || el.id === crop?.id ? "hidden" : undefined,
                        outline:
                          isSel && selected.length > 1
                            ? "var(--ow) solid var(--color-chalk)"
                            : undefined,
                      }}
                    >
                      <div className="size-full">
                        <ElementContent el={el} videos="play" />
                      </div>
                    </div>
                  )
                })}
                {editingTextId &&
                  (() => {
                    const el = elements.find((x) => x.id === editingTextId)
                    return el?.type === "text" ? <TextEditor key={el.id} el={el} k={k} /> : null
                  })()}
                {crop && cropEl?.type === "image" && <CropLayer el={cropEl} crop={crop} k={k} />}
                {trialSlide && !buildPreviewing && (
                  <div
                    data-template-trial
                    style={{ position: "absolute", inset: 0, zIndex: 9400, pointerEvents: "none" }}
                  >
                    <SlideView slide={trialSlide} videos="play" />
                  </div>
                )}
                {buildPreviewing && previewSlide && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      zIndex: 9500,
                      background: "#000",
                      pointerEvents: "none",
                    }}
                  >
                    <SlideView
                      key={buildPreviewToken}
                      slide={previewSlide}
                      videos="play"
                      animateBuilds
                      buildDelaySeconds={0.15}
                    />
                  </div>
                )}
              </div>

              {/* Screen-space overlay: selection frame, guides, marquee and the size readout. */}
              <div className="pointer-events-none absolute inset-0 overflow-visible">
                {edgeGuide && !crop && !buildPreviewing && !trialSlide && <EdgeGuide />}
                {frame && !editingTextId && !crop && !buildPreviewing && !trialSlide && (
                  <SelectionFrame
                    ref={frameRef}
                    frame={frame}
                    words={elements.filter((x) => x.type === "text" && x !== single).map(boxOf)}
                    page={slideSize}
                    k={k}
                    locked={
                      !!single?.locked || (selected.length > 0 && selected.every((x) => x.locked))
                    }
                    resizable={!!single && !single.locked}
                    onResize={(e, handle) => {
                      e.stopPropagation()
                      if (single && !single.locked && e.button === 0)
                        startResize(view, e, single, handle)
                    }}
                    onRotate={(e) => {
                      e.stopPropagation()
                      if (single && !single.locked && e.button === 0) startRotate(view, e, single)
                    }}
                  />
                )}
                <div ref={guideRef} className="absolute inset-0" />
                <div
                  ref={marqueeRef}
                  className="absolute hidden rounded-xs border border-chalk bg-chalk/10 shadow-[0_0_0_1px_var(--color-ink)]"
                />
                <div
                  ref={readoutRef}
                  className="absolute hidden -translate-x-1/2 rounded-full bg-chalk px-2.5 py-0.5 text-xs font-semibold text-ink tabular-nums shadow-lifted"
                />
              </div>
            </div>
          )}
        </div>
        <p className="sr-only" aria-live="polite">
          {`Selected: ${label}`}
        </p>
      </div>
    </StudioContextMenu>
  )
}

function wrapperStyle(el: SlideElement): CSSProperties {
  return {
    position: "absolute",
    left: 0,
    top: 0,
    width: el.w,
    height: el.h,
    transform: `translate(${el.x}px, ${el.y}px) rotate(${el.rotation}deg)`,
    opacity: el.opacity,
    zIndex: el.zIndex,
  }
}
