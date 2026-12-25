import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** A key's name, drawn as a small key. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-6 items-center rounded-sm bg-control px-2 font-sans text-compact font-medium text-text-2",
        className,
      )}
    >
      {children}
    </kbd>
  )
}
