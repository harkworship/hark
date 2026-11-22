import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The card every Live piece sits in (Figma "Piece"): a column with 12 between
 * header and content, 16 padding, radius 30, the card fill, a 1px edge drawn
 * inside so it never changes the size, and the two card shadows.
 */
const PIECE_SHELL =
  "flex min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-card bg-surface p-4 shadow-card inset-ring-1 inset-ring-card-edge"

function PieceShell({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-piece-shell className={cn(PIECE_SHELL, className)} {...props} />
}

export { PIECE_SHELL, PieceShell }
