import type { ReactNode } from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

/** A tooltip that opens above its trigger, so it never covers the tiles below. */
export function Tip({
  label,
  children,
  side = "top",
}: {
  label: ReactNode
  children: ReactNode
  side?: "top" | "bottom" | "left" | "right"
}) {
  return (
    <TooltipPrimitive.Root delayDuration={350}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="z-[70] max-w-xs rounded-chip bg-chalk px-3 py-1.5 text-compact font-medium text-ink shadow-lifted"
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}
