/** The frame around the selected items, with its resize and rotate handles. */
import type { PointerEvent as ReactPointerEvent, Ref } from "react"
import { LockIcon, RotateCwIcon } from "lucide-react"
import { aabb, HANDLE_AT, HANDLES, intersects, rotate, type Handle, type RotBox } from "../geometry"

/** Screen pixels from the frame to the middle of the rotate handle, and half the handle's size. */
const TURN_GAP = 28
const TURN_HALF = 14

/**
 * The side the rotate handle goes on: the first one near the page with no
 * words under the handle, which would take the clicks meant for them.
 */
function turnSide(frame: RotBox, words: RotBox[], page: { w: number; h: number }, k: number) {
  const gap = TURN_GAP / k
  const half = TURN_HALF / k
  const free = (["s", "n", "e", "w"] as const).find((side) => {
    const [fx, fy] = HANDLE_AT[side]
    const [dx, dy] = rotate(
      (fx - 0.5) * (frame.w + gap * 2),
      (fy - 0.5) * (frame.h + gap * 2),
      frame.rotation ?? 0,
    )
    const x = frame.x + frame.w / 2 + dx - half
    const y = frame.y + frame.h / 2 + dy - half
    const handle = { x, y, w: half * 2, h: half * 2 }
    return (
      intersects(handle, { x: -gap, y: -gap, w: page.w + gap * 2, h: page.h + gap * 2 }) &&
      !words.some((box) => intersects(handle, aabb(box)))
    )
  })
  return free ?? "s"
}

export function SelectionFrame({
  ref,
  frame,
  words,
  page,
  k,
  locked,
  resizable,
  onResize,
  onRotate,
}: {
  ref: Ref<HTMLDivElement>
  frame: RotBox & { multi: boolean }
  /** Where the slide's other text boxes are. */
  words: RotBox[]
  page: { w: number; h: number }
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
  const [turnX, turnY] = HANDLE_AT[resizable ? turnSide(frame, words, page, k) : "s"]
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
          const [fx, fy] = HANDLE_AT[hd]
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
          className="pointer-events-auto absolute flex size-7 cursor-grab items-center justify-center rounded-full border border-ink bg-chalk text-ink shadow-lifted"
          style={{
            left: `calc(${turnX * 100}% + ${(turnX * 2 - 1) * TURN_GAP - TURN_HALF}px)`,
            top: `calc(${turnY * 100}% + ${(turnY * 2 - 1) * TURN_GAP - TURN_HALF}px)`,
            touchAction: "none",
          }}
        >
          <RotateCwIcon className="size-3.5" aria-hidden />
        </div>
      )}
    </div>
  )
}
