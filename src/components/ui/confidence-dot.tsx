import * as React from "react"

import { cn } from "@/lib/utils"

function ConfidenceDot({
  className,
  confidence,
  size = "md",
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  confidence: number
  size?: "sm" | "md"
}) {
  return (
    <span
      data-slot="confidence-dot"
      className={cn(
        "inline-block rounded-full",
        size === "sm" ? "size-1.5" : "size-2",
        confidence > 0.8
          ? "bg-confidence-high"
          : confidence >= 0.5
            ? "bg-confidence-mid"
            : "bg-confidence-low",
        className,
      )}
      {...props}
    />
  )
}

export { ConfidenceDot }
