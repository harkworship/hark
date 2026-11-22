import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { keepFocus } from "@/engine/keymap"
import { useScheduleStore, stripCursor } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { hiddenTiles, NONE_HIDDEN, type Hidden } from "@/lib/strip-overflow"
import { cn } from "@/lib/utils"
import type { ScheduleSlide } from "@/types"
import { SlideTile } from "./slide-tile"

/** The item and slide each strip last centred. Kept while it is off the desk. */
const centredBy = new WeakMap<HTMLElement, { item: string | null; slide: number }>()

/** The item and slide the strip centres: Preview's, or the live one while Preview is empty. */
function stripAt() {
  const at = stripCursor()
  return { item: at?.item.id ?? null, slide: at?.index ?? 0 }
}

/**
 * Centre the strip's cursor tile when its item or slide changes. A return to
 * the desk only centres for a change made while away, so a strip the operator
 * scrolled stays put.
 */
function followCursor(strip: HTMLDivElement) {
  let frame = 0
  const check = () => {
    const now = stripAt()
    const seen = centredBy.get(strip)
    // A queued centring is dropped when the cursor is back where it was.
    cancelAnimationFrame(frame)
    if (seen?.item === now.item && seen.slide === now.slide) return
    // After React has drawn the tiles. It only counts once centred, so a strip
    // hidden before the frame centres when it shows again.
    frame = requestAnimationFrame(() => {
      const tile = strip.querySelector<HTMLElement>("[data-cursor]")
      if (tile && scrollsDown(strip)) {
        // A wrapped strip centres the tile's row itself. scrollIntoView would
        // centre it down the whole desk as well.
        const mid = tile.offsetTop + tile.offsetHeight / 2
        strip.scrollTo({ top: mid - strip.clientHeight / 2, behavior: "smooth" })
      } else {
        tile?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" })
      }
      centredBy.set(strip, now)
    })
  }
  check()
  const offSchedule = useScheduleStore.subscribe(check)
  const offBroadcast = useBroadcastStore.subscribe(check)
  return {
    /** Centre again even though the cursor has not moved. */
    recentre: () => {
      centredBy.delete(strip)
      check()
    },
    stop: () => {
      offSchedule()
      offBroadcast()
      cancelAnimationFrame(frame)
    },
  }
}

/** Whether the strip has wrapped its tiles into rows and scrolls down. */
function scrollsDown(strip: HTMLElement): boolean {
  return strip.scrollHeight > strip.clientHeight + 1 && strip.scrollWidth <= strip.clientWidth + 1
}

/** The tiles out of view on each side of the strip, along the way it scrolls. */
function measure(strip: HTMLElement): Hidden {
  const down = scrollsDown(strip)
  if (!down && strip.scrollWidth <= strip.clientWidth + 1) return NONE_HIDDEN
  const span = (el: Element) => {
    const r = el.getBoundingClientRect()
    return down ? { start: r.top, end: r.bottom } : { start: r.left, end: r.right }
  }
  return hiddenTiles(span(strip), [...strip.children].map(span))
}

/**
 * The row of tiles. Four share the width and more scroll sideways. A tall
 * piece wraps them into rows and scrolls down instead. The side with more
 * tiles fades out and carries a count that scrolls a page that way.
 */
export function TileStrip({
  slides,
  cursorAt,
  liveAt,
  previewAt,
}: {
  slides: ScheduleSlide[]
  /** The slide the arrows step from, or -1. */
  cursorAt: number
  /** The slide on screen, or -1. */
  liveAt: number
  /** The slide Preview holds, or -1. */
  previewAt: number
}) {
  const stripRef = useRef<HTMLDivElement | null>(null)
  const [hidden, setHidden] = useState(NONE_HIDDEN)

  const remeasure = useCallback(() => {
    const strip = stripRef.current
    if (!strip) return
    const now = measure(strip)
    setHidden((was) => (was.before === now.before && was.after === now.after ? was : now))
  }, [])

  // Stable, so it binds once per showing.
  const bind = useCallback(
    (strip: HTMLDivElement | null) => {
      stripRef.current = strip
      if (!strip) return
      const follow = followCursor(strip)
      strip.addEventListener("scroll", remeasure, { passive: true })
      // A resize that wraps the tiles into rows, or back into one, moves the
      // cursor tile out of view, so the strip centres it again.
      let wrapped = scrollsDown(strip)
      const resized = () => {
        remeasure()
        const now = scrollsDown(strip)
        if (now === wrapped) return
        wrapped = now
        follow.recentre()
      }
      const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized)
      sized?.observe(strip)
      return () => {
        follow.stop()
        strip.removeEventListener("scroll", remeasure)
        sized?.disconnect()
        stripRef.current = null
      }
    },
    [remeasure],
  )

  // A new item brings a new set of tiles.
  useLayoutEffect(remeasure, [remeasure, slides])

  // Focus on a tile goes along when ↑ or ↓ moves the cursor, so Enter shows
  // the slide the operator stepped to, and Tab comes back to the same place.
  useLayoutEffect(() => {
    const strip = stripRef.current
    const active = document.activeElement
    if (!strip || !(active instanceof HTMLElement) || active.parentElement !== strip) return
    if (active.dataset.cursor !== undefined) return
    const next = strip.querySelector<HTMLElement>("[data-cursor]")
    if (next) keepFocus(next)
  }, [cursorAt])

  const page = (dir: 1 | -1) => {
    const strip = stripRef.current
    if (!strip) return
    const down = scrollsDown(strip)
    const by = dir * 0.8 * (down ? strip.clientHeight : strip.clientWidth)
    strip.scrollBy({ [down ? "top" : "left"]: by, behavior: "smooth" })
  }

  // With no cursor in range, Tab still has one tile to land on.
  const tabAt = cursorAt >= 0 && cursorAt < slides.length ? cursorAt : 0

  return (
    <div className="[container-type:size] relative flex min-h-0 min-w-0 flex-1 [container-name:tiles] slides-flat:self-stretch">
      <div
        ref={bind}
        data-slot="slide-strip"
        data-more-before={hidden.before > 0 || undefined}
        data-more-after={hidden.after > 0 || undefined}
        className={cn(
          // The padding keeps a focused tile's ring inside the scroll box.
          "-m-1 grid min-h-0 min-w-0 flex-1 auto-cols-[max(8.75rem,calc((100%-2.25rem)/4))] grid-flow-col grid-rows-[minmax(0,1fr)] gap-3 overflow-x-auto p-1",
          "slides-tall:grid-flow-row slides-tall:auto-rows-max slides-tall:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] slides-tall:grid-rows-none slides-tall:content-start slides-tall:overflow-x-hidden slides-tall:overflow-y-auto",
        )}
      >
        {slides.map((slide, idx) => (
          <SlideTile
            key={slide.id}
            slide={slide}
            index={idx}
            state={idx === liveAt ? "on-screen" : idx === previewAt ? "in-preview" : "default"}
            cursor={idx === cursorAt}
            tabStop={idx === tabAt}
          />
        ))}
      </div>
      {hidden.before > 0 && <More side="before" count={hidden.before} onPage={() => page(-1)} />}
      {hidden.after > 0 && <More side="after" count={hidden.after} onPage={() => page(1)} />}
    </div>
  )
}

/**
 * How many tiles are off one side of the strip. A press scrolls a page that
 * way. It is for the pointer: the arrow keys already bring a tile into view,
 * so it takes no Tab stop.
 */
function More({
  side,
  count,
  onPage,
}: {
  side: "before" | "after"
  count: number
  onPage: () => void
}) {
  const before = side === "before"
  return (
    <Button
      variant="secondary"
      size="xs"
      tabIndex={-1}
      data-slot="strip-more"
      data-side={side}
      aria-label={`${count} more ${count === 1 ? "slide" : "slides"} ${before ? "before" : "after"}`}
      title={before ? "Scroll back" : "Scroll on"}
      onClick={onPage}
      className={cn(
        // Level with the middle of the thumbnails, which stop growing at 6.5rem.
        "absolute top-[min(3.25rem,calc((100cqh-1.75rem)/2))] -translate-y-1/2 px-2 tabular-nums tiles-short:top-1/2",
        before ? "left-0" : "right-0",
        // A wrapped strip scrolls down, so the counts sit at its top and bottom.
        "slides-tall:top-auto slides-tall:right-auto slides-tall:left-1/2 slides-tall:-translate-x-1/2 slides-tall:translate-y-0",
        before ? "slides-tall:top-0" : "slides-tall:bottom-0",
      )}
    >
      {before && <ChevronLeftIcon className="slides-tall:rotate-90" />}
      {count}
      {!before && <ChevronRightIcon className="slides-tall:rotate-90" />}
    </Button>
  )
}
