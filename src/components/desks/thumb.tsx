import { COLS, type Layout, piecesOn, ROWS } from "@/desks/model"
import { cn } from "@/lib/utils"

/**
 * A small picture of a desk. The output piece is the bright one, never red:
 * red only marks what is on air.
 */
export function DeskThumb({ layout, className }: { layout: Layout; className?: string }) {
  // The span sizes it. Menus resize bare icons, and the svg's size-full keeps it out of that rule.
  return (
    <span aria-hidden className={cn("block h-7 w-11 shrink-0", className)}>
      <svg
        viewBox={`0 0 ${COLS} ${ROWS}`}
        preserveAspectRatio="none"
        // On a picked card the fill is light, so the pieces take the dark selection colors.
        className="size-full rounded-[5px] bg-inset in-data-[state=checked]:bg-sel-text/10"
      >
        {piecesOn(layout).map((id) => {
          const r = layout[id]!
          return (
            <rect
              key={id}
              x={r.x + 0.3}
              y={r.y + 0.4}
              width={r.w - 0.6}
              height={r.h - 0.8}
              rx={0.4}
              className={
                id === "program"
                  ? "fill-text in-data-[state=checked]:fill-sel-text"
                  : "fill-text-3 in-data-[state=checked]:fill-sel-muted/40"
              }
            />
          )
        })}
      </svg>
    </span>
  )
}

/** A desk key shown beside a desk name. */
export function DeskKey({ shortcut }: { shortcut: string | null }) {
  return (
    <kbd
      className={cn(
        "shrink-0 rounded-md px-1.5 py-0.5 font-sans text-xs font-semibold",
        shortcut ? "bg-inset text-text-2" : "text-text-3",
      )}
    >
      {shortcut ?? "No key"}
    </kbd>
  )
}
