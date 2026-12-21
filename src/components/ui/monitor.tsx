import type { ReactNode } from "react"

import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

/**
 * The column inside Preview and On screen (Figma "Monitor" and "Monitor
 * controls"): the monitor on top, the 40px control row at the bottom, at least
 * 8 apart. At strip height the monitor shrinks to the strip and the controls
 * sit beside it. The controls keep room for Show or Clear slide, and the monitor
 * gives way first.
 */
export const MONITOR_CONTENT =
  "flex min-h-0 flex-1 flex-col justify-between gap-2 piece-strip:min-w-0 piece-strip:flex-row piece-strip:items-center piece-strip:justify-start piece-strip:gap-4"

/**
 * The control row under a monitor: 40 tall, 8 between controls. It is a
 * container so its labels can step aside in a narrow piece.
 */
export const MONITOR_CONTROLS =
  "@container/controls flex h-10 shrink-0 items-center gap-2 piece-strip:min-w-20 piece-strip:flex-1"

/** Circle button Dark MD: control/dark with its 1px dark edge. */
export const CIRCLE_DARK = "border-control-edge"

/**
 * A Preview or On screen monitor (Figma `Monitor`): the full width of the
 * piece at the Figma 11:6 shape (363x198 in a 395 piece), radius 14, #050508. A 1px hairline sits
 * inside the edge, or a 3px live ring while something is on air. Both rings
 * are drawn over the picture, so they never change its size. `tag` is the
 * small "Next" or "On air" tag at the top left.
 *
 * The monitor is a size container, so a frame with `STAGE_FIT` inside takes
 * the widest 16:9 box that fits it. A short piece shrinks the monitor's
 * height before the control row.
 */
export function Monitor({
  live = false,
  warn = false,
  tag,
  children,
  className,
}: {
  live?: boolean
  /** Ringed amber: something is wrong with the screen this stands for. */
  warn?: boolean
  tag?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="monitor"
      data-live={live || undefined}
      className={cn(
        "[container-type:size] relative flex aspect-[11/6] min-h-0 w-full shrink items-center justify-center overflow-hidden rounded-md bg-[#050508] [container-name:room] piece-strip:h-full piece-strip:w-auto piece-strip:min-w-0",
        className,
      )}
    >
      {children}
      <span
        aria-hidden
        data-slot="monitor-ring"
        className={cn(
          "pointer-events-none absolute inset-0 rounded-[inherit]",
          live
            ? "inset-ring-3 inset-ring-live"
            : warn
              ? "inset-ring-3 inset-ring-warning"
              : "inset-ring-1 inset-ring-hairline",
        )}
      />
      {/* A strip's monitor is too small to show the tag. Its ring still says on
          air, and a screen reader still reads the tag. */}
      {tag && <div className="absolute top-3.5 left-3.5 flex piece-strip:sr-only">{tag}</div>}
    </div>
  )
}

/** The "Next" tag on Preview (Tag Dark). */
export function NextTag() {
  return <Badge data-slot="monitor-tag">Next</Badge>
}

/** The "On air" tag on On screen (Tag Live). */
/** Taken, but Main is off and the NDI feed isn't carrying it, so the room sees nothing. */
export function RoomOffTag() {
  return (
    <Badge
      data-slot="monitor-tag"
      variant="destructive"
      title="Main is off, and the NDI feed isn't carrying this. Turn Main on in Set up screens."
    >
      Room screen off
    </Badge>
  )
}

export function OnAirTag() {
  return (
    <Badge data-slot="monitor-tag" variant="live">
      On air
    </Badge>
  )
}
