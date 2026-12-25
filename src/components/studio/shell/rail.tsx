import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"

export interface RailTab<T extends string> {
  id: T
  label: string
  icon: LucideIcon
}

export function StudioRail<T extends string>({
  tabs,
  value,
  open,
  onSelect,
  keysBack,
}: {
  tabs: RailTab<T>[]
  value: T
  /** False while the drawer is folded, so no tab looks picked. */
  open: boolean
  onSelect: (id: T) => void
  /** Give the keys back to the slide, so they still work on what is picked there. */
  keysBack: () => void
}) {
  return (
    <nav
      aria-label="Library"
      className="flex w-[88px] shrink-0 flex-col gap-1 rounded-card bg-surface p-1.5 pt-3"
    >
      {tabs.map((t) => {
        const on = open && t.id === value
        const Icon = t.icon
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={on}
            aria-controls="studio-drawer"
            onClick={(e) => {
              onSelect(t.id)
              // Pressed from the keyboard, the tab keeps the keys, so Tab goes on to the next one.
              if (e.detail > 0) keysBack()
            }}
            className={cn(
              "relative flex h-16 flex-col items-center justify-center gap-1 rounded-xl text-compact text-text-3 outline-none hover:bg-control hover:text-text focus-visible:shadow-focus",
              on && "bg-control text-text",
            )}
          >
            {on && (
              <span
                aria-hidden
                className="absolute top-1/2 -left-1.5 h-5 w-[3px] -translate-y-1/2 rounded-full bg-chalk"
              />
            )}
            <Icon className="size-5" aria-hidden />
            {t.label}
          </button>
        )
      })}
    </nav>
  )
}
