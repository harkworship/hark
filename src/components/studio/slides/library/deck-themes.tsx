import { useMemo } from "react"
import { Button } from "@/components/ui/button"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { PresentationTheme } from "@/types"
import { notify } from "@/engine/notify"
import { presentationThemes } from "@/lib/summary-theme"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Helper, Section } from "../../shell"
import { ps } from "../toolbars/panels-behind"

function ThemeTile({ theme, on }: { theme: PresentationTheme; on: boolean }) {
  const slide = useMemo(
    () =>
      flattenForDisplay(
        { id: `theme-${theme.id}`, background: theme.master.background, elements: [] },
        theme.master,
      ),
    [theme],
  )
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Use the ${theme.name} theme on every slide`}
      onClick={() => ps().applyTheme(theme.id)}
      className="text-left outline-none focus-visible:[&>span:first-child]:shadow-focus"
    >
      <span
        className={cn(
          "relative block aspect-video overflow-hidden rounded-sm bg-ink",
          on && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
        )}
      >
        <ScaledSlideView
          slide={slide}
          videos="still"
          className={cn("absolute inset-0", SKIP_OUT_OF_VIEW)}
        />
      </span>
      <span className="mt-1 block truncate text-compact text-text-2">{theme.name}</span>
    </button>
  )
}

/** How long the Undo for Update theme stays in the island. */
const UPDATE_UNDO_MS = 20_000

/** Save the deck's look over a theme. Deck undo leaves themes alone, so this has an Undo of its own. */
function updateTheme(before: PresentationTheme) {
  ps().overwriteTheme(before.id)
  const after = ps().themes.find((t) => t.id === before.id)
  if (!after) return
  notify.success(`Updated ${before.name}`, {
    id: "deck-theme-updated",
    ms: UPDATE_UNDO_MS,
    action: {
      label: "Undo",
      run: () => {
        if (!ps().restoreTheme(before, after))
          notify.info("Could not undo", { detail: "The theme has changed since." })
      },
    },
  })
}

/** Deck themes: a master with its background, fonts and overlays. */
export function ThemesSection() {
  const allThemes = usePresentationStore((s) => s.themes)
  const themes = useMemo(() => presentationThemes(allThemes), [allThemes])
  const activeThemeId = usePresentationStore((s) => s.activeThemeId)
  const title = usePresentationStore((s) => s.draft?.title ?? "")
  const active = themes.find((t) => t.id === activeThemeId)
  const canUpdate = !!active && !active.builtin
  return (
    <Section
      title="Deck themes"
      action={
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            if (canUpdate && active) {
              updateTheme(active)
            } else {
              ps().saveMasterAsTheme(title || "My theme")
              notify.success("Saved as a theme")
            }
          }}
        >
          {canUpdate ? "Update theme" : "Save as theme"}
        </Button>
      }
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-3">
        {themes.map((t) => (
          <ThemeTile key={t.id} theme={t} on={t.id === activeThemeId} />
        ))}
      </div>
      <Helper>A theme sets the master. A slide with its own background keeps it.</Helper>
    </Section>
  )
}
