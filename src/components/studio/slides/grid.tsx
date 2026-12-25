/**
 * Every slide at once. Click picks, Shift or Ctrl click adds to the pick,
 * double-click or Enter opens one. Drag or Ctrl and the arrows reorder.
 */
import { useState } from "react"
import { ChevronLeftIcon, PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { MOD } from "@/lib/keys"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide } from "@/types/presentation"
import { HintRow, StudioContextMenu } from "../shell"
import { openSlide, refocusIfLost } from "./actions"
import { GridTile } from "./grid-tile"
import { GridToolbar } from "./grid-toolbar"
import { ZoomControl } from "./page-strip"
import { useSlidesMenu } from "./slides-menu"
import { useGridDrag, useGridPicks } from "./use-grid"

const ps = () => usePresentationStore.getState()

/** Columns from smallest zoom to largest. Fit is three, like the designs. */
const COLUMNS = [6, 5, 4, 3, 2]
const FIT = 3

const NO_SLIDES: Slide[] = []

/** The side of tile `i` that shows the landing line. The end of a row shows it after its tile. */
function gapBeside(gap: number | null, i: number, cols: number, count: number) {
  if (gap === i) return "before"
  const endOfRow = i % cols === cols - 1 || i === count - 1
  return gap === i + 1 && endOfRow ? "after" : null
}

export function SlideGrid() {
  const slides = usePresentationStore((s) => s.draft?.slides) ?? NO_SLIDES
  const master = usePresentationStore((s) => s.draft?.master)
  const size = usePresentationStore((s) => s.draft?.size)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const [zoomAt, setZoomAt] = useState(COLUMNS.indexOf(FIT))
  const cols = COLUMNS[zoomAt]!
  const picks = useGridPicks(slides, cols)
  const { drag, gap, handlers } = useGridDrag(slides, picks)
  const { menu, aim } = useSlidesMenu(true)
  if (!master) return null
  const { current, picked, said, setSel, focus, pickOne, onPick, onKeyDown } = picks

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-16 shrink-0 items-center gap-4 px-6">
        <h2 className="font-display text-[22px] font-semibold text-text">All slides</h2>
        {picked.length > 1 && (
          <GridToolbar
            slides={slides}
            picked={picked}
            onDeleted={() => {
              setSel([])
              refocusIfLost()
            }}
          />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-4">
        <StudioContextMenu {...menu}>
          <ul
            role="listbox"
            aria-multiselectable
            aria-label={`Slides. Arrows move between them, ${MOD.trim()} and arrows move the slide.`}
            onKeyDown={onKeyDown}
            className="grid gap-x-[30px] gap-y-5"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
            {...handlers}
            {...aim}
          >
            {slides.map((s, i) => (
              <GridTile
                key={s.id}
                slide={s}
                index={i}
                master={master}
                size={size}
                picked={picked.length > 0 ? picked.includes(s.id) : s.id === current}
                active={s.id === activeSlideId}
                tabbable={s.id === current}
                dragging={!!drag?.includes(s.id)}
                gap={gapBeside(gap, i, cols, slides.length)}
                onPick={onPick}
              />
            ))}
          </ul>
        </StudioContextMenu>
        <button
          type="button"
          onClick={() => {
            ps().insertSlide(slides[slides.length - 1]?.id ?? null)
            const added = ps().activeSlideId
            if (!added) return
            pickOne(added)
            focus(added)
          }}
          className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-sm border border-dashed border-text-3 text-[15px] text-text outline-none hover:bg-control focus-visible:shadow-focus"
        >
          <PlusIcon className="size-5" aria-hidden /> Add slide
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {said}
        </span>
      </div>
      <div className="flex h-[76px] shrink-0 items-center gap-6 px-6">
        <Button variant="secondary" onClick={() => openSlide(current ?? slides[0]!.id)}>
          <ChevronLeftIcon /> Back to slide
        </Button>
        <div className="min-w-0 flex-1">
          <HintRow
            hints={[
              [`${MOD}click`, "Add to selection"],
              ["Shift-click", "Select a range"],
              [`${MOD}←→`, "Move"],
              ["Del", "Delete"],
              ["Esc", "Close"],
            ]}
          />
        </div>
        <ZoomControl
          label={cols === FIT ? "Fit" : `${cols} across`}
          onOut={() => setZoomAt((z) => Math.max(0, z - 1))}
          onIn={() => setZoomAt((z) => Math.min(COLUMNS.length - 1, z + 1))}
          canOut={zoomAt > 0}
          canIn={zoomAt < COLUMNS.length - 1}
          menu={COLUMNS.map((c, i) => ({
            label: c === FIT ? "Fit · 3 across" : `${c} across`,
            checked: i === zoomAt,
            onSelect: () => setZoomAt(i),
          }))}
        />
      </div>
    </div>
  )
}
