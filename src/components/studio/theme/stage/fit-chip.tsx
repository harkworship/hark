import { cn } from "@/lib/utils"
import { useThemeUi } from "../studio-ui"
import { fitChip } from "@/lib/song-style"

/**
 * "Layout 40 pt · Fitted to 36 pt", above the slide's top-right corner and
 * level with the toolbar, when a hymn slide's words shrank to fit. Amber when
 * even 24 pt runs over.
 */
export function FitChip() {
  const fit = useThemeUi((s) => (s.mode === "song" ? s.fit : null))
  const text = fitChip(fit)
  if (!text) return null
  return (
    <span
      role="status"
      data-testid="fit-chip"
      className={cn(
        "block rounded-chip bg-ink/85 px-2.5 py-0.5 text-compact font-medium whitespace-nowrap text-white",
        fit?.overflow && "bg-warning text-ink",
      )}
    >
      {text}
    </span>
  )
}
