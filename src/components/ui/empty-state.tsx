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
  className,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  title: string
  detail: string
  children?: ReactNode
  /** Short panels like Transcript. */
  compact?: boolean
  className?: string
}) {
  const text = (
    <>
      <p
        className={cn(
          "font-display leading-tight font-semibold text-text",
          compact ? "text-base" : "text-lg",
        )}
      >
        {title}
      </p>
      <p className="max-w-72 text-compact leading-snug text-text-2 room-short:hidden">{detail}</p>
    </>
  )
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-1 items-center justify-center",
        "flex-col text-center",
        compact ? "gap-1.5 p-3 short:gap-1 short:p-2" : "gap-2 p-4",
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "shrink-0 stroke-[1.25] text-text-2",
          "size-10 room-short:hidden",
          compact && "short:hidden",
        )}
      />
      {text}
      {children && <div className="mt-2 flex flex-col items-center gap-2">{children}</div>}
    </div>
  )
}
