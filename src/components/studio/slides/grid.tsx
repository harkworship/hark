/**
 * Every slide at once. Click picks, Shift or Ctrl click adds to the pick,
 * double-click or Enter opens one. Drag or Ctrl and the arrows reorder.
 */
import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react"
import {
  ArrowRightIcon,
  ChevronLeftIcon,
  CopyPlusIcon,
  EyeIcon,
  EyeOffIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide, SlideMaster } from "@/types/presentation"
import { HintRow, StudioMenu, type MenuSpec } from "../shell"
import { gridCommand } from "../keys"
import { slideTitle } from "./ops"
import { dropIndex, gapAt, rangeIds, shiftIndex } from "./slide-order"
import { HiddenBadge, SlideMenuButton, SlideThumb, TransitionMark, ZoomControl } from "./page-strip"
import { studioUi, useStudioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

/** Columns from smallest zoom to largest. Fit is three, like the designs. */
const COLUMNS = [6, 5, 4, 3, 2]
const FIT = 3

function GridTile({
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
    // listbox holds options, and the menu button stays a Tab stop of its own.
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
}

function openSlide(id: string) {
  studioUi.set({ view: "canvas", slideSel: [id], templatePreview: null })
  ps().setActiveSlide(id)
}

export function SlideGrid() {
  const slides = usePresentationStore((s) => s.draft?.slides)
  const master = usePresentationStore((s) => s.draft?.master)
  const size = usePresentationStore((s) => s.draft?.size)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const sel = useStudioUi((s) => s.slideSel)
  const [zoomAt, setZoomAt] = useState(COLUMNS.indexOf(FIT))
  const [focusId, setFocusId] = useState<string | null>(null)
  const [drag, setDrag] = useState<string[] | null>(null)
  const [gap, setGap] = useState<number | null>(null)
  const [said, setSaid] = useState("")
  const anchor = useRef<string | null>(null)

  if (!slides || !master) return null
  const cols = COLUMNS[zoomAt]
  const current =
    focusId && slides.some((s) => s.id === focusId)
      ? focusId
      : (sel[0] ?? activeSlideId ?? slides[0]?.id)
  const picked = sel.filter((id) => slides.some((s) => s.id === id))
  const targets = picked.length > 0 ? picked : current ? [current] : []
  const allHidden =
    targets.length > 0 && slides.filter((s) => targets.includes(s.id)).every((s) => s.hidden)

  const setSel = (ids: string[]) => studioUi.set({ slideSel: ids })
  const focus = (id: string) => {
    setFocusId(id)
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-grid-button="${id}"]`)?.focus(),
    )
  }

  const onPick = (e: MouseEvent, id: string) => {
    setFocusId(id)
    if (e.shiftKey) {
      setSel(rangeIds(slides, anchor.current, id))
    } else if (e.ctrlKey || e.metaKey) {
      setSel(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
      anchor.current = id
    } else {
      setSel([id])
      anchor.current = id
    }
  }

  const announceMove = (ids: string[]) => {
    const after = usePresentationStore.getState().draft?.slides ?? []
    const at = after.findIndex((s) => s.id === ids[0])
    setSaid(
      ids.length > 1
        ? `Moved ${ids.length} slides to position ${at + 1}`
        : `Moved to position ${at + 1}`,
    )
  }

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const id = (e.target as HTMLElement).dataset.gridButton
    if (!id) return
    const cmd = gridCommand(e, cols)
    if (!cmd) return
    // Esc narrows a selection of several to this slide. Otherwise it goes on
    // to the studio, which backs out of the grid to the slide being edited.
    if (cmd.kind === "escape" && picked.length <= 1) return
    e.preventDefault()
    e.stopPropagation()
    const i = slides.findIndex((s) => s.id === id)
    switch (cmd.kind) {
      case "focus": {
        const next = slides[Math.max(0, Math.min(slides.length - 1, i + cmd.delta))]
        if (!next) return
        if (cmd.extend) setSel(rangeIds(slides, anchor.current ?? id, next.id))
        else {
          setSel([next.id])
          anchor.current = next.id
        }
        focus(next.id)
        return
      }
      case "move": {
        const ids = picked.includes(id) ? picked : [id]
        ps().moveSlides(ids, shiftIndex(slides, ids, cmd.delta))
        announceMove(ids)
        focus(id)
        return
      }
      case "open":
        openSlide(id)
        return
      case "toggle":
        setSel(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
        anchor.current = id
        return
      case "delete": {
        const ids = picked.includes(id) ? picked : [id]
        if (ids.length >= slides.length) return
        ps().deleteSlides(ids)
        setSel([])
        const left = usePresentationStore.getState().draft?.slides ?? []
        const next = left[Math.min(i, left.length - 1)]
        if (next) focus(next.id)
        setSaid(ids.length > 1 ? `Deleted ${ids.length} slides` : "Slide deleted")
        return
      }
      case "duplicate":
        ps().duplicateSlides(picked.includes(id) ? picked : [id])
        return
      case "selectAll":
        setSel(slides.map((s) => s.id))
        return
      case "escape":
        setSel([id])
        return
    }
  }

  const moveMenu: MenuSpec = [
    { label: "Move to start", onSelect: () => ps().moveSlides(targets, 0) },
    { label: "Move to end", onSelect: () => ps().moveSlides(targets, slides.length) },
    "separator",
    ...slides
      .filter((s) => !targets.includes(s.id))
      .map((s) => ({
        label: `After ${slides.indexOf(s) + 1} · ${slideTitle(s.elements)}`,
        onSelect: () => ps().moveSlides(targets, dropIndex(slides, targets, slides.indexOf(s) + 1)),
      })),
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-16 shrink-0 items-center gap-4 px-6">
        <h2 className="font-display text-[22px] font-semibold text-text">All slides</h2>
        {picked.length > 1 && (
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
            <Button
              variant="ghost"
              size="sm"
              onClick={() => ps().setSlidesHidden(picked, !allHidden)}
            >
              {allHidden ? <EyeIcon /> : <EyeOffIcon />} {allHidden ? "Show" : "Hide"}
            </Button>
            <StudioMenu
              spec={moveMenu}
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
                setSel([])
              }}
            >
              <Trash2Icon /> Delete
            </Button>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-4">
        <ul
          role="listbox"
          aria-multiselectable
          aria-label="Slides. Arrows move between them, Ctrl and arrows move the slide."
          onKeyDown={onKeyDown}
          className="grid gap-x-[30px] gap-y-5"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
          onDragStart={(e) => {
            const id = (e.target as HTMLElement).dataset.gridButton
            if (!id) return
            const ids = picked.includes(id) ? picked : [id]
            if (!picked.includes(id)) setSel([id])
            setDrag(ids)
            e.dataTransfer.effectAllowed = "move"
          }}
          onDragOver={(e) => {
            if (!drag) return
            const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-grid-slide]")
            if (!tile) return
            e.preventDefault()
            const i = slides.findIndex((s) => s.id === tile.dataset.gridSlide)
            const r = tile.getBoundingClientRect()
            setGap(gapAt(i, e.clientX, r.left, r.right))
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (drag && gap !== null) {
              ps().moveSlides(drag, dropIndex(slides, drag, gap))
              announceMove(drag)
            }
            setDrag(null)
            setGap(null)
          }}
          onDragEnd={() => {
            setDrag(null)
            setGap(null)
          }}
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
              gap={
                gap === i
                  ? "before"
                  : gap === i + 1 && (i % cols === cols - 1 || i === slides.length - 1)
                    ? "after"
                    : null
              }
              onPick={onPick}
            />
          ))}
        </ul>
        <button
          type="button"
          onClick={() => ps().insertSlide(slides[slides.length - 1]?.id ?? null)}
          className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-sm border border-dashed border-text-3 text-[15px] text-text outline-none hover:bg-control focus-visible:shadow-focus"
        >
          <PlusIcon className="size-5" aria-hidden /> Add slide
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {said}
        </span>
      </div>
      <div className="flex h-[76px] shrink-0 items-center gap-6 px-6">
        <Button variant="secondary" onClick={() => openSlide(current ?? slides[0].id)}>
          <ChevronLeftIcon /> Back to slide
        </Button>
        <div className="min-w-0 flex-1">
          <HintRow
            hints={[
              ["Shift-click", "Add to selection"],
              ["Ctrl ←→", "Move"],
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
