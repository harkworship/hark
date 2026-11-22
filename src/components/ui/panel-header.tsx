import * as React from "react"
import { EllipsisIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { isKeyboardHome } from "@/engine/keymap"
import { cn } from "@/lib/utils"

/**
 * The black Mono card every piece sits on (Figma "Piece" 96:1230). Tall pieces
 * use the 30 px card radius, short strips such as Search and Slides the 22 px
 * tile radius.
 */
export const PIECE_CARD =
  "flex min-h-0 flex-col overflow-hidden rounded-card border border-card-edge bg-surface shadow-card"

/** A short strip of a piece, as Search and Slides are in the Figma. */
export const PIECE_TILE =
  "flex min-h-0 flex-col overflow-hidden rounded-tile border border-card-edge bg-surface shadow-card"

/**
 * A piece's title row: the name in Barlow on the left, the piece's own
 * controls and its ··· menu on the right. The title never wraps, so a narrow
 * piece keeps a one-line header. The header is a container
 * (`@container/panel-header`) so the controls inside can drop their text
 * labels when the piece is narrow instead of being cut off.
 */
function PanelHeader({
  className,
  title,
  icon,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  title: string
  icon?: React.ReactNode
}) {
  return (
    <div
      data-slot="panel-header"
      className={cn(
        "@container/panel-header flex min-h-8 shrink-0 items-center justify-between gap-2 px-4 pt-4 pb-3",
        className,
      )}
      {...props}
    >
      <span className="flex shrink-0 items-center gap-2 font-display text-xl leading-[1.1] font-medium whitespace-nowrap text-text">
        {icon}
        {title}
      </span>
      {children && <div className="flex min-w-0 items-center justify-end gap-1.5">{children}</div>}
    </div>
  )
}

/**
 * The ··· button at the right of a piece's header (Figma "More", 32 px with a
 * ghost ring). It holds what the piece does now and then, so the header keeps
 * only what an operator presses during a service.
 */
function PieceMenu({
  label,
  children,
  className,
}: {
  /** Read out for the button, such as "Schedule options". */
  label: string
  /** DropdownMenuItem elements. */
  children: React.ReactNode
  className?: string
}) {
  const trigger = React.useRef<HTMLButtonElement>(null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="outline"
          size="icon-sm"
          aria-label={label}
          title={label}
          data-slot="piece-menu"
          className={cn("border-ghost text-text", className)}
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-60"
        // Radix puts focus back on the trigger when the menu closes. After a
        // pick with the mouse the trigger would then keep Space and Enter for
        // its menu, so focus stays on the page instead, where Space takes.
        onCloseAutoFocus={(e) => {
          if (!trigger.current || !isKeyboardHome(trigger.current)) e.preventDefault()
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { PanelHeader, PieceMenu }
