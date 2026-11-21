/**
 * The Themes drawer: every presentation theme as a tile with its name and a
 * preview, the default marked, and the ways to open, add, make default and
 * delete. Opening another theme asks first when there are unsaved changes.
 */
import { useMemo } from "react"
import { PlusIcon, StarIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { PresentationTheme } from "@/types"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { Helper } from "../shell"
import { askToLeave, openTheme, presThemeUi } from "./actions"

function Tile({
  theme,
  open,
  isDefault,
}: {
  theme: PresentationTheme
  open: boolean
  isDefault: boolean
}) {
  const slide = useMemo(
    () =>
      flattenForDisplay(
        { id: `theme-${theme.id}`, background: theme.master.background, elements: [] },
        theme.master,
      ),
    [theme],
  )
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
            "relative block aspect-video overflow-hidden rounded-[12px] bg-ink",
            open && "ring-2 ring-chalk ring-offset-2 ring-offset-surface",
          )}
        >
          <ScaledSlideView slide={slide} className="absolute inset-0" />
          {isDefault && (
            <span className="absolute top-1.5 left-1.5 rounded-full bg-chalk px-2 py-0.5 text-[11px] font-semibold text-ink">
              Default
            </span>
          )}
        </span>
        <span className="mt-1 block truncate pr-14 text-[13px] text-text-2">{theme.name}</span>
      </button>
      <div className="absolute right-0 bottom-0 flex gap-0.5">
        <button
          type="button"
          aria-label={
            isDefault
              ? `${theme.name} is used for new presentations`
              : `Use ${theme.name} for new presentations`
          }
          aria-pressed={isDefault}
          disabled={isDefault}
          title="Use for new presentations"
          onClick={() => usePresentationStore.getState().setDefaultPresentationTheme(theme.id)}
          className="grid size-7 place-items-center rounded-full text-text-2 outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:text-text"
        >
          <StarIcon className={cn("size-4", isDefault && "fill-current")} aria-hidden />
        </button>
        {!theme.builtin && (
          <button
            type="button"
            aria-label={`Delete ${theme.name}`}
            title="Delete"
            onClick={() => presThemeUi.set({ deleting: theme.id })}
            className="grid size-7 place-items-center rounded-full text-text-2 outline-none hover:bg-control-hover focus-visible:shadow-focus"
          >
            <Trash2Icon className="size-4" aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}

export function ThemesTab() {
  const themes = usePresentationStore((s) => s.themes)
  const openId = usePresentationStore((s) => s.themeEditingId)
  const defaultId = usePresentationStore((s) => s.defaultPresentationThemeId)
  return (
    <>
      <Button variant="outline" className="w-full" onClick={() => askToLeave(() => openTheme())}>
        <PlusIcon />
        New theme
      </Button>
      <div className="mt-4 grid grid-cols-2 gap-x-2 gap-y-3">
        {themes.map((t) => (
          <Tile key={t.id} theme={t} open={t.id === openId} isDefault={t.id === defaultId} />
        ))}
      </div>
      <Helper>
        The star sets the theme new presentations start with. Your own themes can be deleted.
      </Helper>
    </>
  )
}
