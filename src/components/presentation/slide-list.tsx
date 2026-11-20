import { useState } from "react"
import { PlusIcon, CopyIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { usePresentationStore } from "@/stores/presentation-store"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { cn } from "@/lib/utils"

/** Left rail of slide thumbnails. Click to open, drag to reorder, and add, duplicate or delete. */
export function SlideList() {
  const draft = usePresentationStore((s) => s.draft)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  if (!draft) return null
  const store = usePresentationStore.getState()

  return (
    <div className="flex h-full min-h-0 flex-col border-r border-border bg-card">
      <div className="flex shrink-0 gap-1 border-b border-border p-2">
        <button
          aria-pressed={!masterMode}
          onClick={() => store.setMasterMode(false)}
          className={cn(
            "flex-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
            !masterMode
              ? "border-sel-edge bg-sel text-sel-text"
              : "border-control-line text-muted-foreground hover:text-foreground",
          )}
        >
          Slides
        </button>
        <button
          aria-pressed={masterMode}
          onClick={() => store.setMasterMode(true)}
          title="Edit the deck master (background + overlay applied to every slide)"
          className={cn(
            "flex-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
            masterMode
              ? "border-sel-edge bg-sel text-sel-text"
              : "border-control-line text-muted-foreground hover:text-foreground",
          )}
        >
          Master
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <div className="flex flex-col gap-2">
          {draft.slides.map((slide, idx) => (
            <div
              key={slide.id}
              draggable
              onDragStart={() => setDragIndex(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex !== null && dragIndex !== idx) store.reorderSlides(dragIndex, idx)
                setDragIndex(null)
              }}
              onClick={() => store.setActiveSlide(slide.id)}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border p-1 transition-colors",
                !masterMode && slide.id === activeSlideId
                  ? "border-sel-edge/60 ring-1 ring-sel-edge/40"
                  : "border-border hover:bg-control-hover",
              )}
            >
              <span className="w-4 shrink-0 pt-0.5 text-center text-[0.625rem] text-muted-foreground tabular-nums">
                {idx + 1}
              </span>
              <div className="aspect-video flex-1 overflow-hidden rounded bg-black">
                <ScaledSlideView slide={flattenForDisplay(slide, draft.master)} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 border-t border-border p-2">
        <Button
          variant="outline"
          size="sm"
          className="h-7 flex-1 gap-1 text-xs"
          onClick={() => store.addSlide()}
        >
          <PlusIcon className="size-3.5" />
          Slide
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          title="Duplicate slide"
          onClick={() => activeSlideId && store.duplicateSlide(activeSlideId)}
        >
          <CopyIcon className="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          title="Delete slide"
          disabled={draft.slides.length <= 1}
          onClick={() => activeSlideId && store.deleteSlide(activeSlideId)}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
