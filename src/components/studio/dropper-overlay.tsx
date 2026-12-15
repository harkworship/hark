import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createPortal } from "react-dom"
import { onSlideAt, sampleSlideAt as read, stopReading } from "./dropper"

/** How long a click or the loupe waits for a picture or video copy to load: 30 looks, 100 ms apart. */
const RETRIES = 30
const RETRY_MS = 100

/**
 * Covers the window while you pick a colour off the slide. Click to pick. A
 * click anywhere else, Esc or a right-click stops without picking, so a click
 * meant for the island or a panel never writes a colour. It renders through a
 * portal but stays inside the picker's React tree, so a popover around the
 * picker stays open.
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
  const looking = useRef(0)
  const picking = useRef(0)
  const done = useRef(onDone)
  const pick = useRef(onPick)
  useEffect(() => {
    done.current = onDone
    pick.current = onPick
  })

  // A picture or video is read through a copy, and a copy still loading reads
  // as false. Both the loupe and a click look again for a moment before
  // calling it unreadable.
  const look = (x: number, y: number, tries = 0) => {
    if (!onSlideAt(x, y)) return setHover(null)
    const hex = read(x, y)
    setHover({ x, y, hex })
    if (hex === false && tries < RETRIES) {
      looking.current = window.setTimeout(() => look(x, y, tries + 1), RETRY_MS)
    }
  }
  const take = (x: number, y: number, tries = 0) => {
    const hex = read(x, y)
    if (hex) {
      pick.current(hex)
      return done.current()
    }
    if (hex === false && tries < RETRIES) {
      picking.current = window.setTimeout(() => take(x, y, tries + 1), RETRY_MS)
      return
    }
    setMissed(hex === false ? "unreadable" : "nothing")
  }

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
      window.clearTimeout(looking.current)
      window.clearTimeout(picking.current)
      stopReading()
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
        if (e.button !== 0 || !onSlideAt(e.clientX, e.clientY)) return done.current()
        window.clearTimeout(picking.current)
        take(e.clientX, e.clientY)
      }}
      onPointerMove={(e: ReactPointerEvent) => {
        const { clientX: x, clientY: y } = e
        cancelAnimationFrame(frame.current)
        window.clearTimeout(looking.current)
        frame.current = requestAnimationFrame(() => look(x, y))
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
            : "Click a colour on the slide. Click anywhere else or press Esc to stop."}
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
