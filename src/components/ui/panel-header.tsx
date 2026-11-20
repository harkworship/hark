import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The title never wraps, so a narrow panel keeps a one-line header. The header
 * is a container (`@container/panel-header`) so the controls inside can drop
 * their text labels when the panel is narrow instead of being cut off.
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
        "@container/panel-header flex min-h-11 items-center justify-between gap-2 border-b border-border bg-card px-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.03)]",
        className,
      )}
      {...props}
    >
      <span className="flex shrink-0 items-center gap-2 text-[0.6875rem] font-medium tracking-wider whitespace-nowrap text-muted-foreground uppercase">
        {icon}
        {title}
      </span>
      {children && <div className="flex min-w-0 items-center justify-end gap-1">{children}</div>}
    </div>
  )
}

export { PanelHeader }
