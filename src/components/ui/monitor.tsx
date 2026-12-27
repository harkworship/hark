import type { ReactNode } from "react"

import { Badge } from "@/components/ui/badge"
import { PIECE_SHELL } from "@/components/ui/piece"
import { cn } from "@/lib/utils"

/**
 * The column inside Preview and On screen (Figma "Monitor" and "Monitor
 * controls"): the monitor on top, the 40px control row at the bottom, at least
 * 8 apart. At strip height the monitor shrinks to the strip and the controls
 * sit beside it. The controls keep room for Show or Clear slide, and the monitor
 * gives way first. A tiny piece keeps the row (the shell would hide it), and
 * a short slim one, a tiny one or a strip one side column wide drops the
 * monitor and keeps the controls.
 */
export const MONITOR_CONTENT =
  "flex min-h-0 flex-1 flex-col justify-between gap-2 piece-strip:min-w-0 piece-strip:flex-row piece-strip:items-center piece-strip:justify-start piece-strip:gap-4 piece-mini:min-w-10 piece-tiny:min-w-10 [@container_piece_(max-height:176px)_and_(max-width:160px)]:min-w-10 piece-tiny:flex! [&>[data-slot=monitor]]:piece-mini:hidden [&>[data-slot=monitor]]:piece-tiny:hidden [&>[data-slot=monitor]]:[@container_piece_(max-height:176px)_and_(max-width:160px)]:hidden"

/**
 * The control row under a monitor: 40 tall, 8 between controls. It is a
 * container so its labels can step aside in a narrow piece.
 */
export const MONITOR_CONTROLS =
  "@container/controls flex h-10 shrink-0 items-center gap-2 piece-strip:min-w-20 piece-strip:flex-1 piece-mini:min-w-10 piece-tiny:min-w-10 [@container_piece_(max-height:176px)_and_(max-width:160px)]:min-w-10"

/**
 * The header over a monitor. In the smallest strip, under 104px tall and two
 * side columns wide or less, More goes so the title and the one control fit. A wider
 * or taller piece brings it back.
 */
export const MONITOR_HEADER =
  "piece-mini:piece-tiny:[&_[data-piece-more]]:hidden [@container_piece_(max-height:104px)_and_(max-width:160px)]:[&_[data-slot=panel-title]]:text-base"

/**
 * The Preview or On screen piece. In a band up to 456px wide the header goes
 * on top, so the two match side by side on the default desks. One side column
 * wide and short, the title steps down a size and sits closer to
 * its control, so it can be read.
 */
export const MONITOR_SHELL = `${PIECE_SHELL} [@container_piece_(104px<height<=176px)_and_(max-width:456px)]:flex-col [@container_piece_(104px<height<=176px)_and_(max-width:456px)]:gap-1 [@container_piece_(104px<height<=176px)_and_(max-width:456px)]:[&>[data-slot=panel-header]]:self-auto [@container_piece_(max-height:104px)_and_(max-width:160px)]:gap-2`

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
 * height before the control row. In a strip it is as tall as the row (under
 * the header in a band up to 456px wide) and keeps its shape, narrowing only if it must.
 */
export function Monitor({
  live = false,
  warn = false,
  tag,
  tagLow = false,
  children,
  className,
}: {
  live?: boolean
  /** Ringed amber: something is wrong with the screen this stands for. */
  warn?: boolean
  tag?: ReactNode
  /** The tag goes to the bottom left, off an alert at the top. */
  tagLow?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="monitor"
      data-live={live || undefined}
      className={cn(
        "[container-type:size] relative flex aspect-[11/6] min-h-0 w-full shrink items-center justify-center overflow-hidden rounded-md bg-[#050508] [container-name:room] piece-strip:h-auto piece-strip:w-[calc((100cqh-1.5rem)*11/6)] piece-strip:min-w-12 piece-thin:w-[calc((100cqh-0.75rem)*11/6)] [@container_piece_(104px<height<=176px)_and_(max-width:456px)]:w-[calc((100cqh-3.75rem)*11/6)]",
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
      {tag && (
        <div
          className={cn(
            "absolute left-3.5 flex piece-strip:sr-only",
            tagLow ? "bottom-3.5" : "top-3.5",
          )}
        >
          {tag}
        </div>
      )}
    </div>
  )
}

/**
 * On a small monitor, as in a window 1024 wide, the tag would cover the first
 * words of the slide. The ring and the piece's title say the same there.
 */
const OFF_THE_WORDS = "@max-[280px]/room:sr-only"

/** The "Next" tag on Preview (Tag Dark). */
export function NextTag() {
  return (
    <Badge data-slot="monitor-tag" className={OFF_THE_WORDS}>
      Next
    </Badge>
  )
}

/** Why a mark for something on screen is amber and not red. */
export const ROOM_OFF_WHY =
  "Main is off, and the NDI feed isn't carrying this. Turn Main on in Set up screens."

/**
 * Taken, but Main is off and the NDI feed isn't carrying it, so the room sees
 * nothing. `brief` is for a row, which has room for two words.
 */
export function RoomOffTag({ brief, className }: { brief?: boolean; className?: string }) {
  return (
    <Badge data-slot="monitor-tag" variant="destructive" title={ROOM_OFF_WHY} className={className}>
      <span>{brief ? "Screen off" : "Room screen off"}</span>
    </Badge>
  )
}

/** The "On air" tag on On screen (Tag Live). */
export function OnAirTag() {
  return (
    <Badge data-slot="monitor-tag" variant="live" className={OFF_THE_WORDS}>
      On air
    </Badge>
  )
}
