import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The card every Live piece sits in (Figma "Piece"): a column with 12 between
 * header and content, 16 padding, radius 30, the card fill, a 1px edge drawn
 * inside so it never changes the size, and the two card shadows. At strip
 * height on a desk the header sits beside the content instead of over it,
 * and a piece that is narrow as well keeps only its header, so More is still
 * there.
 */
const PIECE_SHELL =
  "flex min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-card bg-surface p-4 shadow-card inset-ring-1 inset-ring-card-edge piece-strip:flex-row piece-strip:gap-4 piece-strip:py-3 piece-tiny:[&:has(>[data-slot=panel-header])>:not([data-slot=panel-header])]:hidden"

function PieceShell({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-piece-shell className={cn(PIECE_SHELL, className)} {...props} />
}

export { PIECE_SHELL, PieceShell }
