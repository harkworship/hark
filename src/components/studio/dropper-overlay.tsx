import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createPortal } from "react-dom"
import { sampleSlideAt as read, stopReadingVideo } from "./dropper"

/**
 * Covers the window while you pick a colour off the slide. Click to pick, Esc
 * or a right-click to stop. It renders through a portal but stays inside the
 * picker's React tree, so a popover around the picker stays open.
 */
export function DropperOverlay({
  onPick,
  onDone,
}: {
  onPick: (hex: string) => void
  onDone: () => void
}) {
  const [hover, setHover] = useState<{ x: number; y: number; hex: string | false | null } | null>(
    null,
  )
  const [missed, setMissed] = useState<"nothing" | "unreadable" | null>(null)
  const frame = useRef(0)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      done.current()
    }
    window.addEventListener("keydown", key, true)
    return () => {
      window.removeEventListener("keydown", key, true)
      cancelAnimationFrame(frame.current)
      stopReadingVideo()
    }
  }, [])

  return createPortal(
    <div
      data-dropper
      // A modal Studio turns pointer events off on the body, and the overlay sits there.
      className="pointer-events-auto fixed inset-0 z-[80] cursor-crosshair"
      onPointerDown={(e: ReactPointerEvent) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.button !== 0) return done.current()
        const hex = read(e.clientX, e.clientY)
        if (!hex) return setMissed(hex === false ? "unreadable" : "nothing")
        onPick(hex)
        done.current()
      }}
      onPointerMove={(e: ReactPointerEvent) => {
        const { clientX: x, clientY: y } = e
        cancelAnimationFrame(frame.current)
        frame.current = requestAnimationFrame(() => setHover({ x, y, hex: read(x, y) }))
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <p
        role="status"
        className="pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-control px-4 py-2 text-compact text-text shadow-lifted"
      >
        {missed === "nothing"
          ? "There's no colour to pick there. Click on the slide, or press Esc."
          : missed === "unreadable"
            ? "Hark can't read the colour of that picture or video. Try another spot, or press Esc."
            : "Click a colour on the slide. Esc stops."}
      </p>
      {hover?.hex && (
        <span
          aria-hidden
          className="pointer-events-none fixed flex items-center gap-2 rounded-full bg-control py-1 pr-3 pl-1 shadow-lifted"
          style={{ left: hover.x + 16, top: hover.y + 16 }}
        >
          <span
            className="size-7 rounded-full border-2 border-chalk"
            style={{ background: hover.hex }}
          />
          <span className="font-mono text-compact text-text">{hover.hex.toUpperCase()}</span>
        </span>
      )}
    </div>,
    document.body,
  )
}
