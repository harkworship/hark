import { useState } from "react"
import { ChevronDownIcon, CheckIcon } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { flattenForDisplay } from "@/lib/flatten-slide"
import type { PresentationTheme } from "@/types"

/** A 16:9 live preview of a theme's master background and overlays. */
function ThemeThumb({ theme }: { theme: PresentationTheme }) {
  const slide = flattenForDisplay(
    { id: `pick-${theme.id}`, background: theme.master.background, elements: [] },
    theme.master,
  )
  return <ScaledSlideView slide={slide} />
}

/**
 * Theme picker for the presentation editor. It shows a grid of previews rather
 * than a list of names, so you pick a theme by how it looks.
 */
export function PresentationThemePicker() {
  const themes = usePresentationStore((s) => s.themes)
  const activeThemeId = usePresentationStore((s) => s.activeThemeId)
  const [open, setOpen] = useState(false)
  const active = themes.find((t) => t.id === activeThemeId)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          title="Apply a theme"
          className="flex h-8 items-center gap-2 rounded-md border border-control-line bg-control pr-2 pl-1 text-xs text-foreground hover:bg-control-hover"
        >
          <span className="h-6 w-10 shrink-0 overflow-hidden rounded-sm bg-black">
            {active ? <ThemeThumb theme={active} /> : null}
          </span>
          <span className="max-w-28 truncate">{active?.name ?? "Theme…"}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-0 p-2">
        <p className="px-1 pb-2 text-[0.6875rem] font-semibold text-muted-foreground">
          Apply a theme
        </p>
        <div className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto">
          {themes.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                usePresentationStore.getState().applyTheme(t.id)
                setOpen(false)
              }}
              className={cn(
                "group flex flex-col gap-1 rounded-md border p-1 text-left transition-colors",
                t.id === activeThemeId
                  ? "border-sel-edge"
                  : "border-border hover:border-primary/50",
              )}
            >
              <div className="relative aspect-video overflow-hidden rounded bg-black">
                <ThemeThumb theme={t} />
                {t.id === activeThemeId && (
                  <span className="absolute top-1 right-1 rounded-full bg-sel p-0.5">
                    <CheckIcon className="size-2.5 text-sel-text" />
                  </span>
                )}
              </div>
              <span className="truncate px-0.5 text-[0.6875rem] text-foreground">{t.name}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
