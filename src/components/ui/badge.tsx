import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Mono tag (Figma 41:120). Dark for neutral facts, Inset for the same on a
 * raised card, Light for the chosen default, Live only for what is on air,
 * Outline for secondary facts. Positioned, like Button, to keep its hidden words.
 */
const badgeVariants = cva(
  "relative inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full px-2.5 text-sm font-semibold tracking-[-0.005em] whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-control text-text",
        inset: "bg-inset text-text",
        secondary: "bg-chalk text-ink",
        live: "bg-live text-on-live",
        outline: "px-0.5 text-text-2",
        destructive: "bg-warning/15 text-warning",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge }
