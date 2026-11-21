import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Mono text field (Figma 77:2001): 40px, raised fill, a 3:1 control edge. Errors
 * use an amber edge through aria-invalid; red is only for on air.
 */
export const fieldClass =
  "w-full min-w-0 rounded-md border border-control-line bg-control px-3 text-sm text-text transition-[border-color,box-shadow] outline-none placeholder:text-text-dim hover:border-field-edge focus-visible:shadow-focus disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40 aria-invalid:border-warning"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        fieldClass,
        "h-10 file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-text",
        className,
      )}
      {...props}
    />
  )
}

export { Input }
