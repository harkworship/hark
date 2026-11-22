import type { ComponentType, ReactNode } from "react"
import { cn } from "@/lib/utils"

/**
 * What a panel shows when it has nothing yet: a line icon, what is missing
 * and what to do next. A view gets one Glacier button at most, so any action
 * here is passed in by the panel that knows whether it already has one.
 */
export function EmptyState({
  icon: Icon,
  title,
  detail,
  children,
  compact = false,
  inline = false,
  className,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  title: string
  detail: string
  children?: ReactNode
  /** Short panels like Slides and Transcript. */
  compact?: boolean
  /**
   * Wide, short slots like the slide strip: the icon sits beside the text, so
   * the whole state fits in a strip about 90px tall at the smallest window.
   */
  inline?: boolean
  className?: string
}) {
  const text = (
    <>
      <p
        className={cn(
          "font-display leading-tight font-semibold text-text",
          compact || inline ? "text-base" : "text-lg",
        )}
      >
        {title}
      </p>
      <p
        className={cn(
          "max-w-72 text-compact leading-snug text-text-2 monitor-short:hidden",
          compact && "win-tight:hidden",
        )}
      >
        {detail}
      </p>
    </>
  )
  return (
    <div
      data-slot="empty-state"
      data-layout={inline ? "inline" : "stacked"}
      className={cn(
        "flex flex-1 items-center justify-center",
        inline
          ? "gap-3 px-3 py-2 text-left"
          : cn(
              "flex-col text-center",
              compact ? "gap-1.5 p-3 win-short:gap-1 win-short:p-2" : "gap-2 p-4",
            ),
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "shrink-0 stroke-[1.25] text-text-2",
          inline ? "size-8" : cn("size-10 monitor-short:hidden", compact && "win-short:hidden"),
        )}
      />
      {inline ? <div className="flex min-w-0 flex-col gap-0.5">{text}</div> : text}
      {children && <div className="mt-2 flex flex-col items-center gap-2">{children}</div>}
    </div>
  )
}
