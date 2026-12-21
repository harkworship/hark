import * as React from "react"
import { EllipsisIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/**
 * A piece's header (Figma "Piece header"): the title, the piece's own
 * controls, then More. The title never wraps, so a narrow piece keeps a
 * one-line header. The header is a container (`@container/panel-header`) so
 * the controls inside can drop their text labels when the piece is narrow
 * instead of being cut off.
 *
 * `menu` is the items of the More menu, which comes last. A piece that wraps
 * its controls into rows can leave `menu` out and place {@link PieceMore}
 * among its controls instead, so More stays on the title row.
 */
function PanelHeader({
  className,
  title,
  icon,
  menu,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  title: string
  icon?: React.ReactNode
  menu?: React.ReactNode
}) {
  return (
    <div
      data-slot="panel-header"
      className={cn(
        // One side column wide, the title gives way to More rather than push
        // it out of the piece.
        "@container/panel-header flex min-h-8 shrink-0 items-center gap-2 piece-strip:[container-type:normal] piece-strip:self-center piece-narrow:min-w-0 piece-narrow:shrink",
        className,
      )}
      {...props}
    >
      <span className="flex shrink-0 grow items-center gap-2 font-display text-xl leading-[1.1] font-medium whitespace-nowrap text-text piece-narrow:min-w-0 piece-narrow:shrink">
        {icon}
        <span data-slot="panel-title" className="piece-narrow:truncate">
          {title}
        </span>
      </span>
      {children && <div className="flex min-w-0 items-center justify-end gap-1">{children}</div>}
      {menu && <PieceMore title={title}>{menu}</PieceMore>}
    </div>
  )
}

/** More (Figma Circle button Ghost SM): a 32px ring that opens the piece's menu. */
function PieceMore({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`${title} options`}
          title="More"
          data-piece-more
          className="border-ghost"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 bg-popup">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * For a piece header in a short slim strip (under 6.5rem tall, 15 to 24rem
 * wide): the title gives its width to the content beside it and stays for
 * screen readers. Narrower, a tiny piece keeps only its header, so the title
 * stays.
 */
const TITLE_GIVES_WAY =
  "[@container_piece_(max-height:6.5rem)_and_(15rem<width<=24rem)]:[&_[data-slot=panel-title]]:sr-only"

export { PanelHeader, PieceMore, TITLE_GIVES_WAY }
