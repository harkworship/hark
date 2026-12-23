/** What several picked slides can do together. */
import { ArrowRightIcon, CopyPlusIcon, EyeIcon, EyeOffIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide } from "@/types/presentation"
import { StudioMenu, type MenuSpec } from "../shell"
import { slideTitle } from "@/lib/slide-title"
import { dropIndex } from "./slide-order"

const ps = () => usePresentationStore.getState()

function moveMenu(slides: Slide[], ids: string[]): MenuSpec {
  return [
    { label: "Move to start", onSelect: () => ps().moveSlides(ids, 0) },
    { label: "Move to end", onSelect: () => ps().moveSlides(ids, slides.length) },
    "separator",
    ...slides
      .filter((s) => !ids.includes(s.id))
      .map((s) => ({
        label: `After ${slides.indexOf(s) + 1} · ${slideTitle(s.elements)}`,
        onSelect: () => ps().moveSlides(ids, dropIndex(slides, ids, slides.indexOf(s) + 1)),
      })),
  ]
}

export function GridToolbar({
  slides,
  picked,
  onDeleted,
}: {
  slides: Slide[]
  picked: string[]
  onDeleted: () => void
}) {
  const allHidden = slides.filter((s) => picked.includes(s.id)).every((s) => s.hidden)
  return (
    <div
      role="toolbar"
      aria-label={`${picked.length} slides selected`}
      className="flex h-12 items-center gap-1 rounded-full bg-control px-2"
    >
      <span className="px-2 text-[14px] text-text">{picked.length} selected</span>
      <span aria-hidden className="mx-1 h-6 w-px bg-hairline" />
      <Button variant="ghost" size="sm" onClick={() => ps().duplicateSlides(picked)}>
        <CopyPlusIcon /> Duplicate
      </Button>
      <Button variant="ghost" size="sm" onClick={() => ps().setSlidesHidden(picked, !allHidden)}>
        {allHidden ? <EyeIcon /> : <EyeOffIcon />} {allHidden ? "Show" : "Hide"}
      </Button>
      <StudioMenu
        spec={moveMenu(slides, picked)}
        trigger={
          <Button variant="ghost" size="sm">
            <ArrowRightIcon /> Move to…
          </Button>
        }
      />
      <span aria-hidden className="mx-1 h-6 w-px bg-hairline" />
      <Button
        variant="ghost"
        size="sm"
        disabled={picked.length >= slides.length}
        onClick={() => {
          ps().deleteSlides(picked)
          onDeleted()
        }}
      >
        <Trash2Icon /> Delete
      </Button>
    </div>
  )
}
