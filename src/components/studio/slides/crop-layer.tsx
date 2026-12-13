/**
 * Crop on the canvas. The whole photo shows dimmed and the kept part shows
 * bright inside a frame with handles. Drags write to the DOM and the
 * rectangle is stored when the pointer lifts. Apply crop commits it.
 */
import { mediaUrl } from "@/lib/media-ref"
import { useRef, type PointerEvent as ReactPointerEvent } from "react"
import type { ImageElement } from "@/types/presentation"
import { imageFilter } from "@/lib/element-look"
import { CROP_RATIOS, moveRect, resizeRect } from "../crop"
import { HANDLES, type Box, type Handle } from "../geometry"
import { track, unrotate } from "../gesture"
import { studioUi, type CropState } from "./studio-ui"

const POS: Record<Handle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
}

export function CropLayer({ el, crop, k }: { el: ImageElement; crop: CropState; k: number }) {
  const windowRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLImageElement>(null)
  const ox = crop.full.x - el.x
  const oy = crop.full.y - el.y
  const flip =
    el.flipX || el.flipY ? `scale(${el.flipX ? -1 : 1}, ${el.flipY ? -1 : 1})` : undefined
  const filter = imageFilter(el)

  const write = (r: Box) => {
    const w = windowRef.current
    const img = innerRef.current
    if (!w || !img) return
    w.style.left = `${ox + r.x}px`
    w.style.top = `${oy + r.y}px`
    w.style.width = `${r.w}px`
    w.style.height = `${r.h}px`
    img.style.left = `${-r.x}px`
    img.style.top = `${-r.y}px`
  }

  const begin = (e: ReactPointerEvent, handle: Handle | null) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const start = crop.rect
    const ratio = CROP_RATIOS.find((r) => r.id === crop.ratio)?.value ?? null
    const sx = e.clientX
    const sy = e.clientY
    let last = start
    track(
      e.pointerId,
      (ev) => {
        const [dx, dy] = unrotate((ev.clientX - sx) / k, (ev.clientY - sy) / k, el.rotation)
        last = handle
          ? resizeRect(start, handle, dx, dy, crop.full, ratio)
          : moveRect(start, dx, dy, crop.full)
        write(last)
      },
      (ev) => {
        if (!ev) {
          write(start)
          return
        }
        const cur = studioUi.get().crop
        if (cur) studioUi.set({ crop: { ...cur, rect: last } })
      },
    )
  }

  const r = crop.rect
  const hs = 18 / k
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: el.w,
        height: el.h,
        transform: `translate(${el.x}px, ${el.y}px) rotate(${el.rotation}deg)`,
        zIndex: 9000,
      }}
    >
      <img
        src={mediaUrl(el.src)}
        alt=""
        draggable={false}
        style={{
          position: "absolute",
          left: ox,
          top: oy,
          width: crop.full.w,
          height: crop.full.h,
          maxWidth: "none",
          opacity: 0.45,
          filter,
          transform: flip,
          pointerEvents: "none",
        }}
      />
      <div
        ref={windowRef}
        role="group"
        aria-label="Crop area. Drag to move, use the handles to resize."
        onPointerDown={(e) => begin(e, null)}
        style={{
          position: "absolute",
          left: ox + r.x,
          top: oy + r.y,
          width: r.w,
          height: r.h,
          cursor: "move",
          outline: `${2 / k}px solid var(--color-chalk)`,
          touchAction: "none",
        }}
      >
        <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
          <img
            ref={innerRef}
            src={mediaUrl(el.src)}
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              left: -r.x,
              top: -r.y,
              width: crop.full.w,
              height: crop.full.h,
              maxWidth: "none",
              filter,
              transform: flip,
              pointerEvents: "none",
            }}
          />
          {/* Rule of thirds, to help frame the shot. */}
          <div
            aria-hidden
            style={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
              backgroundImage: `linear-gradient(to right, transparent calc(33.33% - ${0.5 / k}px), #fff8 calc(33.33% - ${0.5 / k}px), #fff8 calc(33.33% + ${0.5 / k}px), transparent calc(33.33% + ${0.5 / k}px), transparent calc(66.66% - ${0.5 / k}px), #fff8 calc(66.66% - ${0.5 / k}px), #fff8 calc(66.66% + ${0.5 / k}px), transparent calc(66.66% + ${0.5 / k}px)), linear-gradient(to bottom, transparent calc(33.33% - ${0.5 / k}px), #fff8 calc(33.33% - ${0.5 / k}px), #fff8 calc(33.33% + ${0.5 / k}px), transparent calc(33.33% + ${0.5 / k}px), transparent calc(66.66% - ${0.5 / k}px), #fff8 calc(66.66% - ${0.5 / k}px), #fff8 calc(66.66% + ${0.5 / k}px), transparent calc(66.66% + ${0.5 / k}px))`,
            }}
          />
        </div>
        {HANDLES.map((h) => {
          const [fx, fy] = POS[h]
          const corner = h.length === 2
          const w = corner ? hs : h === "n" || h === "s" ? hs * 1.8 : hs / 2.4
          const ht = corner ? hs : h === "n" || h === "s" ? hs / 2.4 : hs * 1.8
          return (
            <div
              key={h}
              aria-hidden
              onPointerDown={(e) => begin(e, h)}
              style={{
                position: "absolute",
                left: `calc(${fx * 100}% - ${w / 2}px)`,
                top: `calc(${fy * 100}% - ${ht / 2}px)`,
                width: w,
                height: ht,
                borderRadius: hs,
                background: "var(--color-chalk)",
                boxShadow: `0 0 0 ${1 / k}px #0006`,
                cursor: `${h}-resize`,
                touchAction: "none",
              }}
            />
          )
        })}
      </div>
    </div>
  )
}
