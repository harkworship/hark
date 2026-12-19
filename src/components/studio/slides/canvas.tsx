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
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react"
import { LockIcon, RotateCwIcon } from "lucide-react"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  ElementContent,
  SlideBackgroundVideo,
  SlideView,
} from "@/components/presentation/slide-view"
import { slideBackgroundStyle } from "@/lib/slide-style"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { type Slide, type SlideElement } from "@/types/presentation"
import {
  aabb,
  bounds,
  HANDLES,
  marqueeHits,
  pointerAngle,
  rectFromPoints,
  resizeBox,
  rotateTo,
  snapMove,
  type Box,
  type DistanceChip,
  type Guide,
  type Handle,
  type RotBox,
} from "../geometry"
import { canvasCommand } from "../keys"
import { moveRect, resizeRect, CROP_RATIOS } from "../crop"
import { track } from "../gesture"
import { StudioContextMenu, type MenuSpec } from "../shell"
import {
  act,
  currentElements,
  editText,
  focusLost,
  runCanvasCommand,
  scaleText,
  select,
  SLIDE,
} from "./actions"
import { elementMenu, emptyMenu } from "./menus"
import { elementLabel, focusStops, withGroups } from "./ops"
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
const DRAG_SLOP = 3
const SNAP_PX = 6

const boxOf = (el: SlideElement): RotBox => ({
  x: el.x,
  y: el.y,
  w: el.w,
  h: el.h,
  rotation: el.rotation,
})

function place(node: HTMLElement | undefined, b: Box, rot: number) {
  if (!node) return
  node.style.width = `${b.w}px`
  node.style.height = `${b.h}px`
  node.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${rot}deg)`
}

const LINE = "position:absolute;background:var(--color-action);pointer-events:none"

/** Draw snap guides and gap chips into the overlay. Runs only during a drag. */
function drawGuides(
  layer: HTMLDivElement | null,
  k: number,
  guides: Guide[],
  chips: DistanceChip[],
) {
  if (!layer) return
  let html = ""
  for (const g of guides) {
    html +=
      g.axis === "x"
        ? `<div style="${LINE};left:${g.at * k}px;top:${g.from * k}px;width:1px;height:${(g.to - g.from) * k}px"></div>`
        : `<div style="${LINE};top:${g.at * k}px;left:${g.from * k}px;height:1px;width:${(g.to - g.from) * k}px"></div>`
  }
  for (const c of chips) {
    if (c.value < 1) continue
    const len = (c.to - c.from) * k
    const mid = ((c.from + c.to) / 2) * k
    const cross = c.cross * k
    html +=
      c.axis === "x"
        ? `<div style="${LINE};left:${c.from * k}px;top:${cross}px;width:${len}px;height:1px;opacity:.7"></div>`
        : `<div style="${LINE};top:${c.from * k}px;left:${cross}px;height:${len}px;width:1px;opacity:.7"></div>`
    const [x, y] = c.axis === "x" ? [mid, cross] : [cross, mid]
    html += `<div style="position:absolute;left:${x}px;top:${y}px;transform:translate(-50%,-50%);padding:1px 7px;border-radius:999px;background:var(--color-action);color:var(--color-on-action);font:600 12px/18px var(--font-sans,sans-serif);pointer-events:none">${Math.round(c.value)}</div>`
  }
  layer.innerHTML = html
}

type Gesture = { stop: () => void } | null

export function SlidesCanvas() {
  // Only the active slide and the master, so edits to other slides or the
  // title don't render the canvas.
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const slide = usePresentationStore(
    (s) => s.draft?.slides.find((x) => x.id === s.activeSlideId) ?? null,
  )
  const master = usePresentationStore((s) => s.draft?.master ?? null)
  const slideSize = usePresentationStore((s) => s.draft?.size ?? SLIDE)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const selectedIds = usePresentationStore((s) => s.selectedIds)
  const buildPreviewing = usePresentationStore((s) => s.buildPreviewing)
  const buildPreviewToken = usePresentationStore((s) => s.buildPreviewToken)
  const edgeGuide = useStudioUi((s) => s.edgeGuide)
  const zoom = useStudioUi((s) => s.zoom)
  const editingTextId = useStudioUi((s) => s.editingTextId)
  const crop = useStudioUi((s) => s.crop)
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

  // Pick from slide reads this page while the designer is open.
  useEffect(() => setSlideSampler(sampleSlide), [])

  // Stage size, measured by an observer that lives as long as the stage node.
  const [size, setSize] = useState({ w: 0, h: 0 })
  const stageRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect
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

  const selected = useMemo(
    () => elements.filter((e) => selectedIds.includes(e.id)),
    [elements, selectedIds],
  )
  const single = selected.length === 1 ? selected[0] : null
  const frame: (RotBox & { multi: boolean }) | null = single
    ? { ...boxOf(single), multi: false }
    : selected.length > 1
      ? { ...bounds(selected.map(boxOf))!, rotation: 0, multi: true }
      : null

  const showReadout = (text: string, b: Box) => {
    const r = readoutRef.current
    if (!r) return
    r.textContent = text
    r.style.display = "block"
    r.style.left = `${(b.x + b.w / 2) * k}px`
    r.style.top = `${(b.y + b.h) * k + 34}px`
  }
  const clearOverlay = () => {
    if (guideRef.current) guideRef.current.innerHTML = ""
    if (readoutRef.current) readoutRef.current.style.display = "none"
    if (marqueeRef.current) marqueeRef.current.style.display = "none"
    if (frameRef.current) frameRef.current.style.translate = ""
  }

  /** Design pixels under the pointer. */
  const designPoint = (clientX: number, clientY: number) => {
    const r = pageRef.current!.getBoundingClientRect()
    return { x: (clientX - r.left) / k, y: (clientY - r.top) / k }
  }

  // Move

  const startMove = (e: ReactPointerEvent, clickedId: string) => {
    const s = usePresentationStore.getState()
    const all = currentElements()
    const clicked = all.find((x) => x.id === clickedId)
    if (!clicked) return
    const wasOnly = s.selectedIds.length === 1 && s.selectedIds[0] === clickedId
    const own = withGroups(all, [clickedId])
    let sel = s.selectedIds
    if (!sel.includes(clickedId)) {
      sel = own
      s.setSelection(sel)
    }
    const movers = all.filter((x) => sel.includes(x.id) && !x.locked && !x.hidden)
    const starts = new Map(movers.map((m) => [m.id, boxOf(m)]))
    const startBounds = bounds([...starts.values()])
    const others = all.filter((x) => !sel.includes(x.id) && !x.hidden).map((x) => aabb(boxOf(x)))
    const sx = e.clientX
    const sy = e.clientY
    let moved = false
    let dx = 0
    let dy = 0
    gesture.current = {
      stop: track(
        e.pointerId,
        (ev) => {
          if (!startBounds) return
          let mx = (ev.clientX - sx) / k
          let my = (ev.clientY - sy) / k
          if (!moved && Math.hypot(mx * k, my * k) < DRAG_SLOP) return
          moved = true
          // Shift keeps the drag on one axis. Alt turns snapping off.
          if (ev.shiftKey) {
            if (Math.abs(mx) > Math.abs(my)) my = 0
            else mx = 0
          }
          const b = { ...startBounds, x: startBounds.x + mx, y: startBounds.y + my }
          if (!ev.altKey && !(ev.shiftKey && mx === 0 && my === 0)) {
            const snap = snapMove(b, others, slideSize, SNAP_PX / k, {
              edgeGuide,
              hold: ev.shiftKey ? (mx === 0 ? "x" : "y") : undefined,
            })
            mx += snap.dx
            my += snap.dy
            drawGuides(guideRef.current, k, snap.guides, snap.chips)
          } else drawGuides(guideRef.current, k, [], [])
          dx = mx
          dy = my
          for (const [id, st] of starts)
            place(nodes.current.get(id), { ...st, x: st.x + dx, y: st.y + dy }, st.rotation ?? 0)
          if (frameRef.current) frameRef.current.style.translate = `${dx * k}px ${dy * k}px`
        },
        (ev) => {
          gesture.current = null
          clearOverlay()
          if (!ev || !moved) {
            for (const [id, st] of starts) place(nodes.current.get(id), st, st.rotation ?? 0)
            if (ev && !moved) {
              // A plain click inside a bigger selection picks just this item.
              const cur = usePresentationStore.getState().selectedIds
              if (cur.length !== own.length || !own.every((id) => cur.includes(id)))
                s.setSelection(own)
              else if (wasOnly && clicked.type === "text" && !clicked.locked) editText(clickedId)
            }
            return
          }
          const patches: Record<string, Partial<SlideElement>> = {}
          for (const [id, st] of starts)
            patches[id] = { x: Math.round(st.x + dx), y: Math.round(st.y + dy) }
          s.patchElements(patches)
        },
      ),
    }
  }

  // Resize

  const startResize = (e: ReactPointerEvent, handle: Handle) => {
    e.stopPropagation()
    if (!single || single.locked || e.button !== 0) return
    const el = single
    const start = boxOf(el)
    const node = nodes.current.get(el.id)
    const content = node?.firstElementChild as HTMLElement | null
    const corner = handle.length === 2
    const sx = e.clientX
    const sy = e.clientY
    let last: Box = start
    let textScale = 1
    gesture.current = {
      stop: track(
        e.pointerId,
        (ev) => {
          const dx = (ev.clientX - sx) / k
          const dy = (ev.clientY - sy) / k
          // Corners keep the shape. Shift frees it, Alt grows from the centre.
          const keepAspect = corner && !ev.shiftKey
          last = resizeBox(start, handle, dx, dy, { keepAspect, fromCenter: ev.altKey })
          place(node, last, el.rotation)
          if (el.type === "text" && content) {
            textScale = keepAspect ? last.w / start.w : 1
            if (textScale !== 1) {
              content.style.width = `${start.w}px`
              content.style.height = `${start.h}px`
              content.style.transformOrigin = "0 0"
              content.style.transform = `scale(${textScale})`
            } else {
              content.style.cssText = ""
            }
          }
          if (frameRef.current) {
            const f = frameRef.current.style
            f.left = `${last.x * k}px`
            f.top = `${last.y * k}px`
            f.width = `${last.w * k}px`
            f.height = `${last.h * k}px`
          }
          showReadout(
            `${Math.round(last.w)} × ${Math.round(last.h)}`,
            aabb({ ...last, rotation: el.rotation }),
          )
        },
        (ev) => {
          gesture.current = null
          clearOverlay()
          if (content) content.style.cssText = ""
          const resetFrame = () => {
            if (!frameRef.current) return
            const f = frameRef.current.style
            f.left = `${start.x * k}px`
            f.top = `${start.y * k}px`
            f.width = `${start.w * k}px`
            f.height = `${start.h * k}px`
          }
          if (!ev || last === start) {
            place(node, start, el.rotation)
            resetFrame()
            return
          }
          const patch: Partial<SlideElement> = {
            x: Math.round(last.x),
            y: Math.round(last.y),
            w: Math.max(1, Math.round(last.w)),
            h: Math.max(1, Math.round(last.h)),
          }
          if (el.type === "text" && textScale !== 1) Object.assign(patch, scaleText(el, textScale))
          usePresentationStore.getState().updateElement(el.id, patch)
        },
      ),
    }
  }

  // Rotate

  const startRotate = (e: ReactPointerEvent) => {
    e.stopPropagation()
    if (!single || single.locked || e.button !== 0) return
    const el = single
    const node = nodes.current.get(el.id)
    const cx = el.x + el.w / 2
    const cy = el.y + el.h / 2
    const p = designPoint(e.clientX, e.clientY)
    const a0 = pointerAngle(cx, cy, p.x, p.y)
    const rect = pageRef.current!.getBoundingClientRect()
    let rot = el.rotation
    gesture.current = {
      stop: track(
        e.pointerId,
        (ev) => {
          const a = pointerAngle(cx, cy, (ev.clientX - rect.left) / k, (ev.clientY - rect.top) / k)
          rot = rotateTo(el.rotation, a0, a, ev.shiftKey)
          place(node, el, rot)
          if (frameRef.current) frameRef.current.style.transform = `rotate(${rot}deg)`
          showReadout(`${Math.round(rot)}°`, aabb({ ...el, rotation: rot }))
        },
        (ev) => {
          gesture.current = null
          clearOverlay()
          if (!ev || rot === el.rotation) {
            place(node, el, el.rotation)
            if (frameRef.current) frameRef.current.style.transform = `rotate(${el.rotation}deg)`
            return
          }
          usePresentationStore.getState().updateElement(el.id, { rotation: rot })
        },
      ),
    }
  }

  // Marquee

  const startMarquee = (e: ReactPointerEvent) => {
    const s = usePresentationStore.getState()
    const base = e.shiftKey ? s.selectedIds : []
    if (!e.shiftKey && s.selectedIds.length) s.setSelection([])
    const p0 = designPoint(e.clientX, e.clientY)
    const rect = pageRef.current!.getBoundingClientRect()
    let box: Box | null = null
    gesture.current = {
      stop: track(
        e.pointerId,
        (ev) => {
          const p = { x: (ev.clientX - rect.left) / k, y: (ev.clientY - rect.top) / k }
          if (!box && Math.hypot((p.x - p0.x) * k, (p.y - p0.y) * k) < DRAG_SLOP) return
          box = rectFromPoints(p0.x, p0.y, p.x, p.y)
          const m = marqueeRef.current
          if (m) {
            m.style.display = "block"
            m.style.left = `${box.x * k}px`
            m.style.top = `${box.y * k}px`
            m.style.width = `${box.w * k}px`
            m.style.height = `${box.h * k}px`
          }
        },
        (ev) => {
          gesture.current = null
          clearOverlay()
          if (!ev || !box) return
          const all = currentElements().filter((x) => !x.hidden)
          const hits = marqueeHits(
            box,
            all.map((x) => ({ ...boxOf(x), id: x.id })),
          )
          s.setSelection(withGroups(all, [...new Set([...base, ...hits])]))
        },
      ),
    }
  }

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
      startMarquee(e)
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
    startMove(e, hit)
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

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    const ui = studioUi.get()
    if (ui.crop) {
      handleCropKey(e)
      return
    }
    const cmd = canvasCommand(e)
    if (!cmd) return
    // A template on trial covers the slide, so nothing under it can be picked
    // or changed from the keys. Tab moves on and Esc goes back to the slide.
    if (ui.templatePreview) {
      if (cmd.kind !== "cycle" && cmd.kind !== "escape") e.preventDefault()
      return
    }
    // An open panel goes first; the studio backs out of it.
    if (cmd.kind === "escape" && ui.panel) return
    if (cmd.kind === "cycle") {
      // Tab walks through the items in stacking order, each group as one stop.
      // Past either end the selection clears and Tab moves on, so the keyboard
      // can leave the canvas.
      const stops = focusStops(elements)
      const cur = stops.findIndex((stop) => stop.some((id) => selectedIds.includes(id)))
      if (cur === -1 && cmd.back) return
      const next = cur + (cmd.back ? -1 : 1)
      if (next < 0 || next >= stops.length) {
        usePresentationStore.getState().setSelection([])
        return
      }
      e.preventDefault()
      usePresentationStore.getState().setSelection(withGroups(currentElements(), stops[next]))
      return
    }
    if (cmd.kind === "edit") {
      const el = single
      if (el?.type === "image") {
        e.preventDefault()
        act.startCrop()
        return
      }
    }
    if (runCanvasCommand(cmd, e.repeat)) {
      e.preventDefault()
      e.stopPropagation()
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
              aria-label={`Slide canvas. ${elements.length} items. Arrows move, Tab picks the next item, Enter edits.`}
              onKeyDown={onKeyDown}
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
                  <SlideBackgroundVideo video={editing.background.video} />
                )}
                {masterEls.map((el) => (
                  <div
                    key={el.id}
                    data-master-eid={el.id}
                    style={{ ...wrapperStyle(el), pointerEvents: "none" }}
                  >
                    <ElementContent el={el} />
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
                        <ElementContent el={el} />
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
                    <SlideView slide={trialSlide} />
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
                    k={k}
                    locked={
                      !!single?.locked || (selected.length > 0 && selected.every((x) => x.locked))
                    }
                    resizable={!!single && !single.locked}
                    onResize={startResize}
                    onRotate={startRotate}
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

  function handleCropKey(e: ReactKeyboardEvent) {
    const ui = studioUi.get()
    const c = ui.crop
    if (!c) return
    if (e.key === "Enter") {
      e.preventDefault()
      act.applyCrop()
      return
    }
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      act.cancelCrop()
      return
    }
    const cmd = canvasCommand(e)
    if (cmd?.kind === "nudge") {
      e.preventDefault()
      studioUi.set({ crop: { ...c, rect: moveRect(c.rect, cmd.dx, cmd.dy, c.full) } })
    } else if (cmd?.kind === "resize") {
      e.preventDefault()
      const ratio = CROP_RATIOS.find((r) => r.id === c.ratio)?.value ?? null
      studioUi.set({
        crop: { ...c, rect: resizeRect(c.rect, "se", cmd.dw, cmd.dh, c.full, ratio) },
      })
    }
  }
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

const HANDLE_POS: Record<Handle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
}

function SelectionFrame({
  ref,
  frame,
  k,
  locked,
  resizable,
  onResize,
  onRotate,
}: {
  ref: Ref<HTMLDivElement>
  frame: RotBox & { multi: boolean }
  k: number
  locked: boolean
  resizable: boolean
  onResize: (e: ReactPointerEvent, h: Handle) => void
  onRotate: (e: ReactPointerEvent) => void
}) {
  const w = frame.w * k
  const h = frame.h * k
  // Small boxes keep only the corners, so the handles don't pile up.
  const edges = w > 56 && h > 56
  return (
    <div
      ref={ref}
      className={
        frame.multi || locked
          ? "absolute border-2 border-dashed border-chalk shadow-[0_0_0_1px_var(--color-ink)]"
          : "absolute border-2 border-chalk shadow-[0_0_0_1px_var(--color-ink)]"
      }
      style={{
        left: frame.x * k,
        top: frame.y * k,
        width: w,
        height: h,
        transform: `rotate(${frame.rotation ?? 0}deg)`,
        boxSizing: "border-box",
        margin: 0,
      }}
    >
      {locked && (
        <span className="absolute -top-3 -right-3 flex size-6 items-center justify-center rounded-full bg-chalk text-ink shadow-lifted">
          <LockIcon className="size-3.5" aria-label="Locked" />
        </span>
      )}
      {resizable &&
        HANDLES.filter((hd) => edges || hd.length === 2).map((hd) => {
          const [fx, fy] = HANDLE_POS[hd]
          const corner = hd.length === 2
          const hw = corner ? 14 : hd === "n" || hd === "s" ? 24 : 8
          const hh = corner ? 14 : hd === "n" || hd === "s" ? 8 : 24
          return (
            <div
              key={hd}
              data-studio-handle
              onPointerDown={(e) => onResize(e, hd)}
              className="pointer-events-auto absolute rounded-full border border-ink bg-chalk shadow-lifted"
              style={{
                left: `calc(${fx * 100}% - ${hw / 2}px)`,
                top: `calc(${fy * 100}% - ${hh / 2}px)`,
                width: hw,
                height: hh,
                cursor: `${hd}-resize`,
                touchAction: "none",
              }}
            />
          )
        })}
      {resizable && (
        <div
          data-studio-handle
          onPointerDown={onRotate}
          title="Rotate"
          className="pointer-events-auto absolute left-1/2 flex size-7 -translate-x-1/2 cursor-grab items-center justify-center rounded-full border border-ink bg-chalk text-ink shadow-lifted"
          style={{ top: `calc(100% + 14px)`, touchAction: "none" }}
        >
          <RotateCwIcon className="size-3.5" aria-hidden />
        </div>
      )}
    </div>
  )
}
