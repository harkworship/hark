/** One slide in the grid: its picture, its marks and its menu button. */
import { memo, type MouseEvent } from "react"
import { cn } from "@/lib/utils"
import type { Slide, SlideMaster } from "@/types/presentation"
import { openSlide } from "./actions"
import { slideTitle } from "@/lib/slide-title"
import { HiddenBadge, SlideMenuButton, SlideThumb, TransitionMark } from "./page-strip"

/** Repaints only when its own slide or marks change, so give it a steady `onPick`. */
export const GridTile = memo(function GridTile({
  slide,
  index,
  master,
  size,
  picked,
  active,
  tabbable,
  dragging,
  gap,
  onPick,
}: {
  slide: Slide
  index: number
  master: SlideMaster
  size?: { w: number; h: number }
  /** Selected, or the current slide while nothing is: what the grid's actions act on. */
  picked: boolean
  /** The slide the canvas shows. */
  active: boolean
  tabbable: boolean
  dragging: boolean
  gap: "before" | "after" | null
  onPick: (e: MouseEvent, id: string) => void
}) {
  const title = slideTitle(slide.elements)
  const aspect = size && size.w > 0 && size.h > 0 ? `${size.w} / ${size.h}` : "16 / 9"
  return (
    // The button is the option. The list item only lays the tile out, so the
    // listbox holds options, and the menu button is a Tab stop of its own on
    // the slide with focus.
    <li
      role="presentation"
      className={cn("group relative", dragging && "opacity-40")}
      data-grid-slide={slide.id}
    >
      {gap && (
        <span
          aria-hidden
          className={cn(
            "absolute top-0 bottom-7 z-10 w-[3px] rounded-full bg-action",
            gap === "before" ? "-left-[9px]" : "-right-[9px]",
          )}
        />
      )}
      <button
        type="button"
        role="option"
        draggable
        aria-selected={picked}
        aria-current={active ? "page" : undefined}
        data-grid-button={slide.id}
        tabIndex={tabbable ? 0 : -1}
        aria-label={`Slide ${index + 1}, ${title}${slide.hidden ? ", hidden" : ""}`}
        onClick={(e) => onPick(e, slide.id)}
        onDoubleClick={() => openSlide(slide.id)}
        style={{ aspectRatio: aspect }}
        className={cn(
          "relative block w-full overflow-hidden rounded-sm bg-ink outline-none focus-visible:shadow-focus",
          picked
            ? "ring-2 ring-chalk ring-offset-2 ring-offset-surface"
            : "ring-1 ring-hairline hover:ring-text-3",
        )}
      >
        <span className={cn("absolute inset-0", slide.hidden && "opacity-50")}>
          <SlideThumb slide={slide} master={master} size={size} />
        </span>
        <TransitionMark slide={slide} />
        {slide.hidden && <HiddenBadge />}
        {/* The slide on the canvas keeps this mark whatever is selected. */}
        {active && (
          <span
            data-current-mark
            aria-hidden
            className="absolute top-1.5 left-1.5 rounded-full bg-chalk px-2 py-0.5 text-xs font-semibold text-ink"
          >
            On canvas
          </span>
        )}
      </button>
      <SlideMenuButton
        slideId={slide.id}
        index={index}
        tabbable={tabbable}
        hints
        className={cn(
          "absolute top-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100",
          slide.hidden ? "right-10" : "right-1.5",
        )}
      />
      <div className="mt-2 truncate text-[14px] text-text">
        {index + 1} · {title}
        {slide.hidden && <span className="text-text-3"> · Hidden</span>}
      </div>
    </li>
  )
})
