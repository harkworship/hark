/**
 * The page strip under the canvas, plus the slide thumbnail and zoom control
 * the grid view shares with it.
 */
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  EyeOffIcon,
  LayersIcon,
  LayoutGridIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { startMove } from "@/lib/dragged"
import { ALT } from "@/lib/keys"
import { scrollBehavior } from "@/lib/motion"
import { cn, SKIP_OUT_OF_VIEW } from "@/lib/utils"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide, SlideMaster } from "@/types/presentation"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { StudioContextMenu, StudioMenu, Tip, type MenuSpec } from "../shell"
import { deleteSlides, refocusIfLost } from "./actions"
import { TRANSITION_PRESETS, slideMenu, slideMenuTitle } from "./menus"
import { slideTitle } from "@/lib/slide-title"
import { dropIndex, gapAt, shiftIndex } from "./slide-order"
import { useSlidesMenu } from "./slides-menu"
import { ZOOM_STEPS, stepZoom, studioUi, useStudioUi } from "./studio-ui"

const ps = () => usePresentationStore.getState()

/** A picture of one slide with the master merged in. Repaints only when the slide changes. */
export const SlideThumb = memo(function SlideThumb({
  slide,
  master,
  size,
}: {
  slide: Slide
  master: SlideMaster
  size?: { w: number; h: number }
}) {
  const flat = useMemo(() => flattenForDisplay(slide, master, size), [slide, master, size])
  return (
    <ScaledSlideView
      slide={flat}
      videos="still"
      className={cn("absolute inset-0", SKIP_OUT_OF_VIEW)}
    />
  )
})

/** The small "Fade" style mark on a slide with its own transition. */
export function TransitionMark({ slide }: { slide: Slide }) {
  const t = slide.transition
  if (!t || t.type === "none") return null
  const label = TRANSITION_PRESETS.find((p) => p.type === t.type)?.label ?? "Transition"
  return (
    <span className="absolute right-1.5 bottom-1.5 flex h-6 items-center gap-1 rounded-sm bg-ink/85 px-2 text-xs font-medium text-text">
      {label}
    </span>
  )
}

export function HiddenBadge() {
  return (
    <span
      className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full bg-ink/85 text-text"
      aria-hidden
    >
      <EyeOffIcon className="size-4" />
    </span>
  )
}

/** The "…" on a slide, with the shared slide menu. */
export const SlideMenuButton = memo(function SlideMenuButton({
  slideId,
  index,
  tabbable,
  hints,
  className,
}: {
  slideId: string
  index: number
  /** Only the slide Tab lands on has a menu Tab stops at, so a long deck isn't a hundred stops. */
  tabbable: boolean
  /** Name the keys that do the same, for where a slide has them. */
  hints?: boolean
  className?: string
}) {
  const spec = useCallback((): MenuSpec => slideMenu(slideId, hints), [slideId, hints])
  const [open, setOpen] = useState(false)
  return (
    <StudioMenu
      spec={spec}
      title={open ? slideMenuTitle(slideId) : undefined}
      onOpenChange={(o) => {
        setOpen(o)
        studioUi.set({ menuOpen: o })
      }}
      side="top"
      trigger={
        <button
          type="button"
          tabIndex={tabbable ? 0 : -1}
          aria-label={`Slide ${index + 1} options`}
          className={cn(
            "relative flex size-7 items-center justify-center rounded-full bg-ink/85 text-text outline-none after:absolute after:-inset-1 hover:bg-control focus-visible:shadow-focus data-[state=open]:bg-chalk data-[state=open]:text-ink",
            className,
          )}
        >
          <EllipsisIcon className="size-4" />
        </button>
      }
    />
  )
})

/** On a narrow stage the sizes in the menu do the zooming, and the slides get the room. */
const ZOOM_STEP = "rounded-full @max-[640px]/stage:hidden"

/** − Fit + with a menu of fixed sizes on the middle label. */
export function ZoomControl({
  label,
  onOut,
  onIn,
  canOut = true,
  canIn = true,
  menu,
}: {
  label: string
  onOut: () => void
  onIn: () => void
  canOut?: boolean
  canIn?: boolean
  menu: MenuSpec
}) {
  return (
    <div
      className="flex h-10 items-center rounded-full bg-control p-0.5"
      role="group"
      aria-label="Zoom"
    >
      <Tip label="Zoom out">
        <Button
          variant="ghost"
          size="icon-sm"
          className={ZOOM_STEP}
          aria-label="Zoom out"
          onClick={onOut}
          disabled={!canOut}
        >
          <MinusIcon />
        </Button>
      </Tip>
      <StudioMenu
        spec={menu}
        side="top"
        align="end"
        trigger={
          <button
            type="button"
            aria-label={`Zoom ${label}. Pick a size`}
            className="relative z-1 h-8 min-w-14 rounded-full px-2 text-[14px] font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus"
          >
            {label}
          </button>
        }
      />
      <Tip label="Zoom in">
        <Button
          variant="ghost"
          size="icon-sm"
          className={ZOOM_STEP}
          aria-label="Zoom in"
          onClick={onIn}
          disabled={!canIn}
        >
          <PlusIcon />
        </Button>
      </Tip>
    </div>
  )
}

/** Zoom for the canvas. Null zoom fits the slide to the stage. */
export function CanvasZoom() {
  const zoom = useStudioUi((s) => s.zoom)
  const fitScale = useStudioUi((s) => s.fitScale)
  const cur = zoom ?? fitScale
  const menu: MenuSpec = [
    { label: "Fit", checked: zoom === null, onSelect: () => studioUi.set({ zoom: null }) },
    ...ZOOM_STEPS.filter((z) => z >= 0.25).map((z) => ({
      label: `${Math.round(z * 100)}%`,
      checked: zoom !== null && Math.abs(zoom - z) < 0.001,
      onSelect: () => studioUi.set({ zoom: z }),
    })),
  ]
  return (
    <ZoomControl
      label={zoom === null ? "Fit" : `${Math.round(zoom * 100)}%`}
      onOut={() => studioUi.set({ zoom: stepZoom(cur, -1) })}
      onIn={() => studioUi.set({ zoom: stepZoom(cur, 1) })}
      canOut={cur > ZOOM_STEPS[0]! + 0.001}
      canIn={cur < ZOOM_STEPS[ZOOM_STEPS.length - 1]! - 0.001}
      menu={menu}
    />
  )
}

const StripThumb = memo(function StripThumb({
  slide,
  index,
  master,
  size,
  active,
  tabbable,
  gap,
}: {
  slide: Slide
  index: number
  master: SlideMaster
  size?: { w: number; h: number }
  active: boolean
  /** The one thumb Tab lands on: the current slide, or the first in master mode. */
  tabbable: boolean
  gap: "before" | "after" | null
}) {
  const title = slideTitle(slide.elements)
  const ratio = size && size.w > 0 && size.h > 0 ? size.w / size.h : 16 / 9
  const width = Math.round(74 * ratio)
  return (
    <div className="group relative shrink-0" style={{ width }} data-strip-slide={slide.id}>
      {gap && (
        <span
          aria-hidden
          className={cn(
            "absolute -top-0.5 bottom-6 w-[3px] rounded-full bg-action",
            gap === "before" ? "-left-[7px]" : "-right-[7px]",
          )}
        />
      )}
      <button
        type="button"
        draggable
        data-strip-button={slide.id}
        tabIndex={tabbable ? 0 : -1}
        aria-current={active ? "page" : undefined}
        aria-label={`Slide ${index + 1}, ${title}${slide.hidden ? ", hidden" : ""}. ${ALT.trim()} and arrows move it.`}
        onClick={() => {
          studioUi.set({ templatePreview: null, slideSel: [slide.id] })
          ps().setActiveSlide(slide.id)
        }}
        style={{ aspectRatio: `${ratio}` }}
        className={cn(
          "relative block w-full overflow-hidden rounded-sm bg-ink outline-none focus-visible:shadow-focus",
          active
            ? "ring-2 ring-chalk ring-offset-2 ring-offset-surface"
            : "opacity-80 hover:opacity-100",
          slide.hidden && "opacity-50",
        )}
      >
        <SlideThumb slide={slide} master={master} size={size} />
        <TransitionMark slide={slide} />
      </button>
      <SlideMenuButton
        slideId={slide.id}
        index={index}
        tabbable={tabbable}
        className={cn(
          "absolute top-1.5 right-1.5",
          !active &&
            "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100",
        )}
      />
      <div
        className={cn("mt-1 truncate text-xs", active ? "font-semibold text-text" : "text-text-2")}
      >
        {index + 1} · {title}
        {slide.hidden && " · Hidden"}
      </div>
    </div>
  )
})

/** Show each scroll arrow only when there is more to see that way. */
function showArrows(list: HTMLElement) {
  const arrow = (way: string) =>
    list.parentElement?.querySelector<HTMLElement>(`[data-strip-${way}]`)
  const left = arrow("left")
  const right = arrow("right")
  if (left) left.hidden = list.scrollLeft <= 2
  if (right) right.hidden = list.scrollLeft + list.clientWidth >= list.scrollWidth - 2
}

/** Scroll until the whole slide shows. */
function bringIn(list: HTMLElement, id: string | null) {
  const tile = id && list.querySelector(`[data-strip-slide="${id}"]`)
  // An arrow that comes or goes changes the strip's width, so look again after.
  for (let i = 0; i < 2; i++) {
    if (tile) tile.scrollIntoView({ block: "nearest", inline: "nearest" })
    showArrows(list)
  }
}

/** Thumbnails of every slide, Add slide, Master, Grid view and zoom. */
export function PageStrip() {
  const slides = usePresentationStore((s) => s.draft?.slides)
  const master = usePresentationStore((s) => s.draft?.master)
  const size = usePresentationStore((s) => s.draft?.size)
  const activeSlideId = usePresentationStore((s) => s.activeSlideId)
  const masterMode = usePresentationStore((s) => s.masterMode)
  const scroller = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [gap, setGap] = useState<number | null>(null)
  const [said, setSaid] = useState("")
  const { menu, aim } = useSlidesMenu()

  const scrollRef = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node
    if (!node) return
    const row = node.parentElement!
    const check = () => showArrows(node)
    // The row keeps its size when an arrow comes or goes, so slides scrolled to
    // by hand stay put. A drawer or the window takes room from the row itself.
    const ro = new ResizeObserver((sized) => {
      if (!sized.some((s) => s.target === row)) return check()
      bringIn(node, ps().masterMode ? null : ps().activeSlideId)
    })
    ro.observe(node)
    ro.observe(row)
    node.addEventListener("scroll", check, { passive: true })
    return () => {
      ro.disconnect()
      node.removeEventListener("scroll", check)
    }
  }, [])

  const count = slides?.length
  useLayoutEffect(() => {
    const list = scroller.current
    if (!list) return
    const current = masterMode ? null : activeSlideId
    bringIn(list, current)
    // Undo can bring back another slide than the one with the keys, and Delete
    // must take the one on the canvas.
    if (current && list.contains(document.activeElement?.closest("[data-strip-button]") ?? null)) {
      list.querySelector<HTMLElement>(`[data-strip-button="${current}"]`)?.focus()
    }
  }, [activeSlideId, masterMode, count, size])

  if (!slides || !master) return null

  const focusSlide = (id: string) =>
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-strip-button="${id}"]`)?.focus()
      if (scroller.current) bringIn(scroller.current, id)
    })

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const id = (e.target as HTMLElement).dataset.stripButton
    if (!id) return
    const i = slides.findIndex((s) => s.id === id)
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0
    if (dir) {
      e.preventDefault()
      if (e.altKey) {
        const to = shiftIndex(slides, [id], dir)
        ps().moveSlides([id], to)
        const at = ps().draft?.slides.findIndex((x) => x.id === id) ?? -1
        setSaid(`Moved to position ${at + 1}`)
        focusSlide(id)
        return
      }
      const next = slides[i + dir]
      if (next) {
        studioUi.set({ templatePreview: null })
        ps().setActiveSlide(next.id)
        focusSlide(next.id)
      }
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault()
      const next = e.key === "Home" ? slides[0]! : slides[slides.length - 1]!
      ps().setActiveSlide(next.id)
      focusSlide(next.id)
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault()
      if (!deleteSlides([id])) return
      studioUi.set({ templatePreview: null, slideSel: [] })
      setSaid("Slide deleted")
      // The slide that moved up into the place of this one.
      focusSlide((slides[i + 1] ?? slides[i - 1])!.id)
    }
  }

  const addSlide = () => {
    ps().insertSlide(masterMode ? null : activeSlideId)
    const added = ps().activeSlideId
    if (added) focusSlide(added)
  }

  const scrollBy = (dir: number) =>
    scroller.current?.scrollBy({ left: dir * 300, behavior: scrollBehavior() })

  return (
    <div className="flex h-[112px] shrink-0 items-center gap-2 px-4">
      <Tip label="Edit the master. It sits behind every slide.">
        <button
          type="button"
          aria-pressed={masterMode}
          onClick={() => ps().setMasterMode(!masterMode)}
          className={cn(
            "flex h-[74px] w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-sm text-xs text-text-2 outline-none hover:bg-control focus-visible:shadow-focus",
            masterMode && "bg-chalk text-ink hover:bg-chalk",
          )}
        >
          <LayersIcon className="size-4" aria-hidden />
          Master
        </button>
      </Tip>
      <Button
        variant="ghost"
        size="icon-sm"
        data-strip-left
        hidden
        aria-label="Scroll slides left"
        onClick={() => scrollBy(-1)}
      >
        <ChevronLeftIcon />
      </Button>
      <StudioContextMenu {...menu}>
        <div
          ref={scrollRef}
          role="group"
          aria-label="Slides. Arrows go between them, Delete takes one off."
          onKeyDown={onKeyDown}
          {...aim}
          className="flex min-w-0 flex-1 scroll-px-2 gap-3.5 overflow-x-auto px-2 pt-2 [scrollbar-width:none]"
          onDragOver={(e) => {
            if (!drag) return
            const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-strip-slide]")
            // The landing line sits between thumbs, so letting go on it counts too.
            if (tile || gap !== null) e.preventDefault()
            if (!tile) return
            const i = slides.findIndex((s) => s.id === tile.dataset.stripSlide)
            const r = tile.getBoundingClientRect()
            setGap(gapAt(i, e.clientX, r.left, r.right))
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (drag && gap !== null) ps().moveSlides([drag], dropIndex(slides, [drag], gap))
            setDrag(null)
            setGap(null)
          }}
          onDragStart={(e) => {
            const id = (e.target as HTMLElement).dataset.stripButton
            if (!id) return
            setDrag(id)
            startMove(e)
          }}
          onDragEnd={() => {
            setDrag(null)
            setGap(null)
          }}
        >
          {slides.map((s, i) => (
            <StripThumb
              key={s.id}
              slide={s}
              index={i}
              master={master}
              size={size}
              active={!masterMode && s.id === activeSlideId}
              tabbable={masterMode ? i === 0 : s.id === activeSlideId}
              gap={gap === i ? "before" : gap === i + 1 && i === slides.length - 1 ? "after" : null}
            />
          ))}
        </div>
      </StudioContextMenu>
      <Button
        variant="ghost"
        size="icon-sm"
        data-strip-right
        hidden
        aria-label="Scroll slides right"
        onClick={() => scrollBy(1)}
      >
        <ChevronRightIcon />
      </Button>
      <Tip label="Add a blank slide after this one">
        <button
          type="button"
          onClick={addSlide}
          className="flex h-[74px] w-[74px] shrink-0 flex-col items-center justify-center gap-1 rounded-sm border border-dashed border-control-line text-xs text-text-2 outline-none hover:bg-control focus-visible:shadow-focus"
        >
          <PlusIcon className="size-4" aria-hidden />
          Add slide
        </button>
      </Tip>
      <Tip label="See every slide at once">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            // A side panel has nothing to set in the grid. The grid opens on the
            // slide on the canvas, not on one picked before it.
            studioUi.set({ view: "grid", panel: null, slideSel: [] })
            refocusIfLost()
          }}
        >
          <LayoutGridIcon />
          <span className="@max-[640px]/stage:sr-only">Grid view</span>
        </Button>
      </Tip>
      <CanvasZoom />
      <span className="sr-only" role="status">
        {said}
      </span>
    </div>
  )
}
