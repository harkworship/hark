import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The card every Live piece sits in (Figma "Piece"): a column with 12 between
 * header and content, 16 padding, radius 30, the card fill, a 1px edge drawn
 * inside so it never changes the size, and the two card shadows. At strip
 * height on a desk the header sits beside the content instead of over it,
 * and a piece that is narrow as well keeps only its header, so More is still
 * there. It is positioned, so anything placed absolutely is cut off by the card
 * and can never make the desk scroll.
 */
const PIECE_SHELL =
  "relative flex min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-card bg-surface p-4 shadow-card inset-ring-1 inset-ring-card-edge piece-strip:flex-row piece-strip:gap-4 piece-strip:py-3 piece-thin:py-1.5 piece-tiny:[&:has(>[data-slot=panel-header])>:not([data-slot=panel-header])]:hidden"

/**
 * For a piece whose content wants a row of its own: in a slim strip of the
 * middle band (121 tall, 384px wide or less) the header goes back on top and
 * the content sits under it, since there is no width to put it beside.
 */
const BAND_SLIM_COLUMN =
  "piece-band:piece-slim:flex-col piece-band:piece-slim:gap-1 piece-band:piece-slim:[&>[data-slot=panel-header]]:self-auto"

function PieceShell({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-piece-shell className={cn(PIECE_SHELL, className)} {...props} />
}

export { BAND_SLIM_COLUMN, PIECE_SHELL, PieceShell }
