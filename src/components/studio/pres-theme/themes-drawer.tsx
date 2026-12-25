/**
 * The Themes drawer: every presentation theme as a tile with its name and a
 * preview, the default marked, and the ways to open, add, make default and
 * delete. Opening another theme asks first when there are unsaved changes.
 */
import { useMemo } from "react"
import { PlusIcon, StarIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { PresentationTheme } from "@/types"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { judgeSummary } from "@/lib/summary-readability"
import { sampleFill } from "@/lib/summary-samples"
import {
  deckMaster,
  isSummaryTheme,
  presentationThemes,
  sampleElements,
  summaryThemes,
} from "@/lib/summary-theme"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Helper } from "../shell"
import { askToLeave, openTheme, presThemeUi } from "./actions"

function Tile({
  theme,
  open,
  isDefault,
  inUse,
}: {
  theme: PresentationTheme
  open: boolean
  isDefault: boolean
  inUse: boolean
}) {
  const summary = isSummaryTheme(theme)
  const slide = useMemo(
    () =>
      summary
        ? flattenForDisplay(
            {
              id: `theme-${theme.id}`,
              background: theme.master.background,
              elements: sampleElements(theme.master, sampleFill(theme.master, "first").fill).filter(
                (e) => e.role,
              ),
            },
            deckMaster(theme.master),
          )
        : flattenForDisplay(
            { id: `theme-${theme.id}`, background: theme.master.background, elements: [] },
            theme.master,
          ),
    [theme, summary],
  )
  const hard = useMemo(() => {
    if (!summary) return false
    const r = judgeSummary(theme.master, sampleFill(theme.master, "long").fill)
    return !!r && !r.ok
  }, [theme, summary])
  return (
    <div className="group relative">
      <button
        type="button"
        aria-pressed={open}
        aria-label={`Open ${theme.name}`}
        onClick={() => !open && askToLeave(() => openTheme(theme.id))}
        className="block w-full text-left outline-none focus-visible:[&>span:first-child]:shadow-focus"
      >
        <span
          className={cn(
            "relative block aspect-video overflow-hidden rounded-sm bg-ink",
            open && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
          )}
        >
          <ScaledSlideView
            slide={slide}
            videos="still"
            className={cn("absolute inset-0", SKIP_OUT_OF_VIEW)}
          />
          {hard && (
            <span
              title="Hard to read on long points"
              className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-full bg-ink/80 px-2 py-0.5 text-2xs text-white"
            >
              <span aria-hidden className="size-2 rounded-full bg-warning" />
              Hard to read on long points
            </span>
          )}
          {isDefault && (
            <span className="absolute top-1.5 left-1.5 rounded-full bg-chalk px-2 py-0.5 text-2xs font-semibold text-ink">
              Default
            </span>
          )}
        </span>
        <span className="mt-0.5 block truncate pr-14 text-compact leading-7 text-text-2">
          {theme.name}
        </span>
      </button>
      <div className="absolute right-0 bottom-0 flex gap-0.5">
        <button
          type="button"
          hidden={summary}
          aria-label={
            isDefault
              ? `${theme.name} is used for new presentations`
              : `Use ${theme.name} for new presentations`
          }
          aria-pressed={isDefault}
          disabled={isDefault}
          title="Use for new presentations"
          onClick={() => usePresentationStore.getState().setDefaultPresentationTheme(theme.id)}
          className="relative grid size-7 place-items-center rounded-full text-text-2 outline-none after:absolute after:-inset-x-px after:-inset-y-1 hover:bg-control-hover focus-visible:shadow-focus disabled:text-text"
        >
          <StarIcon className={cn("size-4", isDefault && "fill-current")} aria-hidden />
        </button>
        {!theme.builtin && (
          // The wrapper carries the tip, because a disabled button takes no pointer events.
          <span title={inUse ? "In use today. Pick another theme first." : "Delete"}>
            <Button
              type="button"
              aria-label={`Delete ${theme.name}`}
              disabled={inUse}
              onClick={() => presThemeUi.set({ deleting: theme.id })}
              variant="ghost"
              size="icon"
              className="relative size-7 text-text-2 after:absolute after:-inset-x-px after:-inset-y-1"
            >
              <Trash2Icon className="size-4" aria-hidden />
            </Button>
          </span>
        )}
      </div>
    </div>
  )
}

export function ThemesTab() {
  const all = usePresentationStore((s) => s.themes)
  const kind = usePresentationStore((s) => s.themeDraftKind)
  const openId = usePresentationStore((s) => s.themeEditingId)
  const defaultId = usePresentationStore((s) => s.defaultPresentationThemeId)
  const inUse = usePresentationStore((s) => s.inUseThemeIds)
  const themes = kind === "summary" ? summaryThemes(all) : presentationThemes(all)
  return (
    <>
      <Button
        variant="outline"
        className="w-full"
        onClick={() => askToLeave(() => openTheme(undefined, kind))}
      >
        <PlusIcon />
        New theme
      </Button>
      <div className="mt-4 grid grid-cols-2 gap-x-2 gap-y-1.5">
        {themes.map((t) => (
          <Tile
            key={t.id}
            theme={t}
            open={t.id === openId}
            isDefault={kind !== "summary" && t.id === defaultId}
            inUse={inUse.includes(t.id)}
          />
        ))}
      </div>
      <Helper>
        {kind === "summary"
          ? "Pick the look for sermon summaries in Settings, or for one deck in Preview. Your own themes can be deleted unless today's summary uses them."
          : "The star sets the theme new presentations start with. Your own themes can be deleted."}
      </Helper>
    </>
  )
}
