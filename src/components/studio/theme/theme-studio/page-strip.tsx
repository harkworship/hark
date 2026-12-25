/** The strip of the hymn's slides under the stage. */
import { useLayoutEffect, useRef } from "react"
import { useBroadcastStore } from "@/stores"
import { useThemeUi } from "../studio-ui"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { isChorusSlide, slideDeps } from "@/lib/song-style"
import { scrollBehavior } from "@/lib/motion"
import { showSlide, onStage } from "../actions"
import { cn } from "@/lib/utils"
import { LiveThumb } from "../thumb"

const subscribeStage = (onChange: () => void) => {
  const a = useBroadcastStore.subscribe(onChange)
  const b = useThemeUi.subscribe(onChange)
  return () => {
    a()
    b()
  }
}

/** A page of the strip each way. */
function scrollStrip(list: HTMLElement, dir: 1 | -1) {
  list.scrollBy?.({ left: dir * Math.max(120, list.clientWidth * 0.8), behavior: scrollBehavior() })
}

/** Set the strip's arrows through the DOM, so scrolling never renders React. */
function showArrows(list: HTMLElement) {
  const prev = list.parentElement?.querySelector<HTMLButtonElement>("[data-strip-prev]")
  const next = list.parentElement?.querySelector<HTMLButtonElement>("[data-strip-next]")
  if (!prev || !next) return
  const max = list.scrollWidth - list.clientWidth
  const scrolls = max > 1
  prev.hidden = !scrolls
  next.hidden = !scrolls
  prev.disabled = list.scrollLeft <= 1
  next.disabled = list.scrollLeft >= max - 1
}

/** Scroll until the picked slide shows, and fit the arrows. */
function bringIn(list: HTMLElement) {
  const picked = list.querySelector('[data-slide][aria-pressed="true"]')
  picked?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  showArrows(list)
}

/** Keep the arrows in step with the strip's scroll, and the picked slide in view at any width. */
function watchStrip(list: HTMLElement): () => void {
  const update = () => showArrows(list)
  const ro = new ResizeObserver(() => bringIn(list))
  ro.observe(list)
  list.addEventListener("scroll", update, { passive: true })
  return () => {
    ro.disconnect()
    list.removeEventListener("scroll", update)
  }
}

const ARROW =
  "flex size-9 shrink-0 items-center justify-center rounded-full bg-control text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:opacity-40"

/**
 * The hymn's slides, in the order the output shows them, each drawn with the
 * theme on show. A thumb redraws only when something it shows changed.
 */
export function PageStrip() {
  const samples = useThemeUi((s) => s.samples)
  const sample = useThemeUi((s) => s.sample)
  const results = useThemeUi((s) => s.readability)
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (listRef.current ? watchStrip(listRef.current) : undefined), [])
  // Once the new tiles are in the page: the picked one shows and the arrows fit them.
  useLayoutEffect(() => {
    if (listRef.current) bringIn(listRef.current)
  }, [samples, sample])
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <button
        type="button"
        data-strip-prev
        aria-label="Earlier slides"
        className={ARROW}
        onClick={(e) => {
          const list =
            e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-strip-list]")
          if (list) scrollStrip(list, -1)
        }}
      >
        <ChevronLeftIcon aria-hidden className="size-4" />
      </button>
      <div
        ref={listRef}
        data-strip-list
        className="flex min-w-0 flex-1 items-start gap-2 overflow-x-auto py-1 [scrollbar-width:thin]"
        role="group"
        aria-label="Slides"
      >
        {samples.map((s, i) => {
          const bad = results[i] && !results[i].ok
          const chorus = isChorusSlide(s.verse)
          const on = sample === i
          return (
            <button
              key={s.id}
              type="button"
              data-slide
              aria-pressed={on}
              aria-label={`Slide ${s.name}${bad ? ", hard to read" : ""}`}
              onClick={() => showSlide(i)}
              className="flex shrink-0 flex-col items-center gap-1.5 rounded-tile p-1 outline-none hover:bg-control focus-visible:shadow-focus"
            >
              <span
                className={cn(
                  "relative overflow-hidden rounded ring-1 ring-hairline",
                  on && "ring-2 ring-chalk",
                )}
              >
                <LiveThumb
                  verse={s.verse}
                  width={STRIP_THUMB}
                  current={onStage}
                  subscribe={subscribeStage}
                  depsOf={slideDeps}
                />
                {chorus && (
                  <span
                    aria-hidden
                    className="absolute top-1 left-1 rounded bg-black/80 px-1.5 text-2xs leading-4 font-medium text-white"
                  >
                    Chorus
                  </span>
                )}
                {bad && (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-1 ring-ink"
                  />
                )}
              </span>
              <span
                className={cn(
                  "text-xs leading-4 font-medium whitespace-nowrap",
                  on ? "text-text" : "text-text-2",
                )}
              >
                {s.name}
              </span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        data-strip-next
        aria-label="Later slides"
        className={ARROW}
        onClick={(e) => {
          const list =
            e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-strip-list]")
          if (list) scrollStrip(list, 1)
        }}
      >
        <ChevronRightIcon aria-hidden className="size-4" />
      </button>
    </div>
  )
}

/** Width of a strip thumb. 16:9, so 68 high. */
const STRIP_THUMB = 120
