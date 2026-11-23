import { useCallback, useState } from "react"
import { ChevronLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  placeCard,
  tour,
  useTour,
  type Box,
  type Placement,
  type TourKeys,
  type TourStep,
} from "@/lib/tour"
import { cn } from "@/lib/utils"

/**
 * The tour card and the veil behind it. The desk dims except the part the
 * card is about, which keeps a white ring. The tour ends when the island has a
 * warning (see `tour.start`), so it never competes with fixing it.
 */
export function Tour() {
  const steps = useTour((s) => s.steps)
  const at = useTour((s) => s.at)
  if (!steps) return null
  const step = steps[at]
  return (
    <>
      <p role="status" className="sr-only">
        Tour, step {at + 1} of {steps.length}: {step.title}
      </p>
      <TourStepView key={step.id} step={step} at={at} count={steps.length} />
    </>
  )
}

interface Measured {
  /** The part, padded for its ring. Null when the card sits in the middle. */
  ring: Box | null
  place: Placement
}

const PAD = 6

function measure(root: HTMLElement, step: TourStep): Measured {
  const card = root.querySelector<HTMLElement>("[data-tour-card]")!
  const bar = document.querySelector('[data-slot="top-bar"]')?.getBoundingClientRect()
  const view = { width: window.innerWidth, height: window.innerHeight, top: bar?.bottom }
  // Every part of the step that is on screen, ringed as one box.
  const parts = (step.target ?? [])
    .map((sel) => document.querySelector(sel))
    .filter((el): el is Element => el !== null && el.getClientRects().length > 0)
  let ring: Box | null = null
  if (parts.length > 0) {
    parts[0].scrollIntoView?.({ block: "nearest", inline: "nearest" })
    const rs = parts.map((el) => el.getBoundingClientRect())
    const left = Math.min(...rs.map((r) => r.left))
    const top = Math.min(...rs.map((r) => r.top))
    const right = Math.max(...rs.map((r) => r.right))
    const bottom = Math.max(...rs.map((r) => r.bottom))
    ring = {
      left: left - PAD,
      top: top - PAD,
      width: right - left + PAD * 2,
      height: bottom - top + PAD * 2,
    }
  }
  const size = { width: card.offsetWidth, height: card.offsetHeight }
  return { ring, place: placeCard(ring, size, view) }
}

const FOCUSABLE = "button:not(:disabled)"

function TourStepView({ step, at, count }: { step: TourStep; at: number; count: number }) {
  const [box, setBox] = useState<Measured | null>(null)
  const last = at === count - 1

  // Measured once the card is in the page, then again if the window resizes.
  // Focus moves into the card and stays there until the tour ends. The tour's
  // keys are heard on the whole document, so they work wherever focus is.
  const bind = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) return
      const card = root.querySelector<HTMLElement>("[data-tour-card]")!
      const again = () => setBox(measure(root, step))
      again()
      root.querySelector<HTMLElement>("[data-tour-next]")?.focus()
      // Once the tour has ended, focus is on its way back and is let go.
      const keep = (e: FocusEvent) => {
        if (!useTour.getState().steps) return
        if (e.target instanceof Node && !root.contains(e.target)) {
          root.querySelector<HTMLElement>("[data-tour-next]")?.focus()
        }
      }
      const keys = (e: KeyboardEvent) => {
        if (e.key === "Escape") tour.end(true)
        else if (e.key === "ArrowRight") tour.next(true)
        else if (e.key === "ArrowLeft") tour.back(true)
        else if (e.key === "Tab") {
          // Tab goes round the card's buttons and never leaves it.
          const all = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE))
          const i = all.indexOf(document.activeElement as HTMLElement)
          const to = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : (i + 1) % all.length
          all[to]?.focus()
        } else return
        e.preventDefault()
      }
      window.addEventListener("resize", again)
      document.addEventListener("focusin", keep)
      document.addEventListener("keydown", keys)
      return () => {
        window.removeEventListener("resize", again)
        document.removeEventListener("focusin", keep)
        document.removeEventListener("keydown", keys)
      }
    },
    [step],
  )

  const ring = box?.ring ?? null
  const place = box?.place
  const titleId = `tour-title-${step.id}`
  const bodyId = `tour-body-${step.id}`

  return (
    <div ref={bind} data-slot="tour" className="fixed inset-0 z-50">
      {/* Clicks land here, so nothing underneath changes during the tour. It
          keeps focus where it is, since the page under it can't have it. */}
      <div aria-hidden className="absolute inset-0" onMouseDown={(e) => e.preventDefault()} />
      {box && <Veil ring={ring} />}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-tour-card
        style={place ? { left: place.left, top: place.top } : undefined}
        className={cn(
          "absolute flex w-[min(370px,calc(100vw-32px))] flex-col gap-3 rounded-lg border border-card-edge bg-ink p-6 text-text shadow-[0_12px_32px_#00000066]",
          // Hidden until measured, but still focusable: a webview won't
          // focus Next under visibility: hidden.
          !place && "opacity-0",
        )}
      >
        {place?.side && <Arrow side={place.side} at={place.arrow} />}
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-text-2">
            {at + 1} of {count}
          </p>
          <span aria-hidden className="flex items-center gap-1.5">
            {Array.from({ length: count }, (_, i) => (
              <span
                key={i}
                className={cn("h-1.5 rounded-full", i === at ? "w-4 bg-chalk" : "w-1.5 bg-text-3")}
              />
            ))}
          </span>
        </div>
        <h2 id={titleId} className="font-display text-2xl leading-tight font-semibold">
          {step.title}
        </h2>
        <p id={bodyId} className="text-[15px] leading-snug text-text-2">
          {step.body}
        </p>
        {step.keys && <KeyRows rows={step.keys()} />}
        <div className="mt-2 flex items-center gap-2">
          <Button variant="ghost" className="-ml-3" onClick={(e) => tour.end(e.detail === 0)}>
            Skip tour
          </Button>
          <span className="flex-1" />
          {at > 0 && (
            <Button variant="outline" onClick={(e) => tour.back(e.detail === 0)}>
              <ChevronLeftIcon />
              Back
            </Button>
          )}
          <Button data-tour-next onClick={(e) => tour.next(e.detail === 0)}>
            {last ? "Done" : "Next"}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** The keys for a step, a row each: the keycaps, then what they do. */
function KeyRows({ rows }: { rows: TourKeys[] }) {
  return (
    <ul data-tour-keys className="flex flex-col gap-2 border-t border-hairline pt-3">
      {rows.map((row) => (
        <li key={row.label} className="flex items-center gap-3">
          <span className="flex shrink-0 items-center gap-1">
            {row.keys
              .flatMap((k) => k.split(" "))
              .map((cap, i) => (
                <kbd
                  key={i}
                  className="flex h-7 min-w-7 items-center justify-center rounded-md bg-raised px-1.5 font-sans text-compact font-semibold"
                >
                  {cap}
                </kbd>
              ))}
          </span>
          <span className="min-w-0 text-sm text-text-2">{row.label}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Dim the whole window, top bar too, except the part in the ring. The ring's
 * own shadow is the dim, so the hole has the pieces' round corners. A plain
 * dim, since a blur over the whole desk costs every frame on a slow laptop.
 */
function Veil({ ring }: { ring: Box | null }) {
  const dim = "color-mix(in srgb, var(--color-ink) 80%, transparent)"
  if (!ring) {
    return (
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{ background: dim }}
      />
    )
  }
  return (
    <div
      aria-hidden
      data-tour-ring
      style={{
        ...ring,
        // The piece's own corner, grown by the gap around it.
        borderRadius: `calc(var(--radius-card) + ${PAD}px)`,
        boxShadow: `0 0 0 2px white, 0 0 0 200vmax ${dim}`,
      }}
      className="pointer-events-none absolute"
    />
  )
}

/** The small point on the card's edge, aimed at the part. */
function Arrow({ side, at }: { side: NonNullable<Placement["side"]>; at: number }) {
  const along = side === "left" || side === "right" ? { top: at } : { left: at }
  return (
    <span
      aria-hidden
      style={along}
      className={cn(
        "absolute size-3.5 rotate-45 border-card-edge bg-ink",
        side === "left" && "-right-[8px] -translate-y-1/2 border-t border-r",
        side === "right" && "-left-[8px] -translate-y-1/2 border-b border-l",
        side === "below" && "-top-[8px] -translate-x-1/2 border-t border-l",
        side === "above" && "-bottom-[8px] -translate-x-1/2 border-r border-b",
      )}
    />
  )
}
