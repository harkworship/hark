/** The frame around the selected items, with its resize and rotate handles. */
import type { PointerEvent as ReactPointerEvent, Ref } from "react"
import { LockIcon, RotateCwIcon } from "lucide-react"
import { HANDLES, type Handle, type RotBox } from "../geometry"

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

export function SelectionFrame({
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
