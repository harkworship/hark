/**
 * Picks the look of a sermon summary. The list is shared by Settings, the
 * Preview chip and the Summary piece menu. A theme that reads badly on a
 * long point carries an amber dot and says so, and can still be picked.
 */
import { useMemo, useState, type KeyboardEvent } from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { judgeSummary } from "@/lib/summary-readability"
import { sampleFill } from "@/lib/summary-samples"
import { pickSummaryTheme, summaryThemes } from "@/lib/summary-theme"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { PresentationTheme } from "@/types"

/** Whether a saved theme is hard to read on a long point. A photo is not judged here. */
function hardOnLong(theme: PresentationTheme): boolean {
  const r = judgeSummary(theme.master, sampleFill(theme.master, "long").fill)
  return !!r && !r.ok
}

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }

/**
 * Arrow keys move along the list and leave the pick to Enter, Space or a click,
 * since a pick closes the list. WebKit draws no ring for a move from code when
 * the mouse opened the list, unless it is asked to.
 */
function moveAlong(e: KeyboardEvent<HTMLElement>) {
  const d = STEP[e.key]
  if (!d) return
  e.preventDefault()
  e.stopPropagation()
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')]
  const at = rows.indexOf(e.target as HTMLElement)
  rows[(at + d + rows.length) % rows.length]?.focus({ focusVisible: true })
}

export function SummaryThemeList({
  value,
  onPick,
}: {
  /** The id of the theme in use. */
  value: string | null
  onPick: (id: string) => void
}) {
  const all = usePresentationStore((s) => s.themes)
  const themes = useMemo(
    () => summaryThemes(all).map((t) => ({ theme: t, hard: hardOnLong(t) })),
    [all],
  )
  /** The one row Tab lands on: the last with focus, the one in use at first. */
  const [stop, setStop] = useState(value)
  const tabTo = themes.some((t) => t.theme.id === stop) ? stop : themes[0]?.theme.id
  return (
    <div
      role="radiogroup"
      aria-label="Summary theme"
      onKeyDown={moveAlong}
      className="flex flex-col gap-0.5"
    >
      {themes.map(({ theme, hard }) => (
        <button
          key={theme.id}
          type="button"
          role="radio"
          aria-checked={theme.id === value}
          tabIndex={theme.id === tabTo ? 0 : -1}
          onFocus={() => setStop(theme.id)}
          onClick={() => onPick(theme.id)}
          className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-compact text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
        >
          <CheckIcon
            aria-hidden
            className={cn("size-4 shrink-0", theme.id === value ? "opacity-100" : "opacity-0")}
          />
          <span className="min-w-0 flex-1 truncate">{theme.name}</span>
          {hard && (
            <span className="flex shrink-0 items-center gap-1.5 text-text-2">
              <span aria-hidden className="size-2 rounded-full bg-warning" />
              Hard to read on long points
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

/** A button that opens the list. The name ellipsizes, so a long one never widens the piece. */
export function SummaryThemePicker({
  id,
  own,
  onPick,
  variant = "outline",
  size = "sm",
  prefix,
  className,
}: {
  id?: string
  /** The pick this control writes, or null when it follows Settings. */
  own: string | null
  onPick: (id: string) => void
  variant?: "outline" | "secondary" | "ghost"
  size?: "sm" | "xs"
  prefix?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const themes = usePresentationStore((s) => s.themes)
  const settingsId = useSettingsStore((s) => s.summaryThemeId)
  const now = pickSummaryTheme(themes, own, settingsId)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant={variant}
          size={size}
          title={now?.name}
          className={cn("max-w-full min-w-0", className)}
        >
          <span className="min-w-0 truncate">
            {prefix}
            {now?.name ?? "Notes"}
          </span>
          <ChevronDownIcon aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-1.5">
        <SummaryThemeList
          value={now?.id ?? null}
          onPick={(pick) => {
            setOpen(false)
            onPick(pick)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** The pick for one deck, as a question over the page. Picking closes it. */
export function SummaryThemeDialog({
  open,
  own,
  onOpenChange,
  onPick,
}: {
  open: boolean
  own: string | null
  onOpenChange: (open: boolean) => void
  onPick: (id: string) => void
}) {
  const themes = usePresentationStore((s) => s.themes)
  const settingsId = useSettingsStore((s) => s.summaryThemeId)
  const now = pickSummaryTheme(themes, own, settingsId)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Theme for this summary</DialogTitle>
          <DialogDescription>
            The next point you show uses it. What is on screen now stays as it is.
          </DialogDescription>
        </DialogHeader>
        <SummaryThemeList
          value={now?.id ?? null}
          onPick={(id) => {
            onOpenChange(false)
            onPick(id)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
