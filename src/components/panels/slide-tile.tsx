import { memo } from "react"
import { FilmIcon } from "lucide-react"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slideTitle } from "@/components/studio/slides/ops"
import { scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { mediaStyle } from "@/lib/media-frame"
import { cn } from "@/lib/utils"
import type { MediaItem, ScheduleSlide } from "@/types"

export type TileState = "default" | "in-preview" | "on-screen"

const STATE_WORD: Record<TileState, string> = {
  default: "",
  "in-preview": "In preview",
  "on-screen": "On screen",
}

/**
 * The name under a tile. An image or video goes by its kind, and a deck slide
 * by its number and the words that name it, as the Studio's strip does.
 */
function tileName(slide: ScheduleSlide, index: number): string {
  if (slide.media) return slide.media.kind === "image" ? "Image" : "Video"
  if (!slide.slide) return slide.label
  const title = slideTitle(slide.slide.elements)
  return title === "Untitled" ? slide.label : `${index + 1} · ${title}`
}

/**
 * A live slide tile (Figma "Live slide tile"): the slide's words or picture on
 * the monitor black, then its name and state. The ring is drawn inside, so a
 * state never moves the tile: a hairline by default, chalk while Preview holds
 * the slide, red while it is on screen. The cursor in neither state (after
 * Black or Clear, say) keeps a ghost ring so the arrows' place still shows.
 * A click previews the slide. A double-click or Enter shows it, and Enter is
 * kept from the global keys so it never Takes twice. Only the cursor's tile
 * is a Tab stop, so a long deck is one stop and not one per slide.
 */
export const SlideTile = memo(function SlideTile({
  slide,
  index,
  state,
  cursor,
  tabStop,
}: {
  slide: ScheduleSlide
  index: number
  state: TileState
  cursor: boolean
  tabStop: boolean
}) {
  const words =
    slide.render.segments
      .map((s) => s.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim() || slide.render.reference
  return (
    <button
      type="button"
      tabIndex={tabStop ? 0 : -1}
      data-cursor={cursor || undefined}
      data-live={state === "on-screen" || undefined}
      data-state={state}
      onClick={() => scheduleActions.previewSlide(index)}
      onDoubleClick={() => scheduleActions.showSlide(index)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
        e.preventDefault()
        if (!e.repeat) scheduleActions.showSlide(index)
      }}
      className="group flex min-h-0 min-w-0 flex-col gap-2 rounded-md text-left outline-none focus-visible:shadow-focus"
    >
      <div
        className={cn(
          "relative flex max-h-26 min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-md bg-[#050508] px-1.5 transition-shadow",
          // Wrapped tiles keep the screen's shape, since no row sets their height.
          "slides-tall:aspect-video slides-tall:max-h-none slides-tall:flex-none",
          state === "on-screen"
            ? "inset-ring-2 inset-ring-live"
            : state === "in-preview"
              ? "inset-ring-2 inset-ring-chalk"
              : cursor
                ? "inset-ring-1 inset-ring-ghost"
                : "inset-ring-1 inset-ring-hairline group-hover:inset-ring-ghost",
        )}
      >
        {slide.slide ? (
          <div className="absolute inset-0.5 overflow-hidden rounded-[calc(var(--radius-md)-2px)]">
            <ScaledSlideView slide={slide.slide} />
          </div>
        ) : slide.media ? (
          <div className="absolute inset-0.5 overflow-hidden rounded-[calc(var(--radius-md)-2px)]">
            <MediaThumb media={slide.media} state={state} />
          </div>
        ) : (
          <p className="line-clamp-3 text-center text-sm leading-[1.3] font-semibold tracking-[-0.005em] text-text tiles-short:line-clamp-2">
            {words}
          </p>
        )}
      </div>
      <span className="flex h-5 shrink-0 items-center gap-2 text-sm tracking-[-0.005em] whitespace-nowrap tiles-short:sr-only">
        <span
          className={cn(
            "truncate leading-[1.3] font-semibold",
            state === "default" && !cursor ? "text-text-2" : "text-text",
          )}
        >
          {tileName(slide, index)}
        </span>
        {state !== "default" && (
          <span className="shrink-0 leading-[1.4] text-text-2">{STATE_WORD[state]}</span>
        )}
      </span>
    </button>
  )
})

/**
 * An image or video in a tile, fitted and framed the way the screen shows it.
 * The copy on air or in Preview carries the zoom the operator is setting, so
 * the tile follows that one. A video shows a still frame and never plays here.
 */
function MediaThumb({ media, state }: { media: MediaItem; state: TileState }) {
  const staged = useBroadcastStore((s) =>
    state === "on-screen" ? s.programMedia : state === "in-preview" ? s.previewMedia : null,
  )
  const shown = staged?.id === media.id ? staged : media
  if (shown.kind === "image") {
    return (
      <img
        src={shown.src}
        alt={shown.name}
        draggable={false}
        className="h-full w-full"
        style={mediaStyle(shown)}
      />
    )
  }
  return (
    <>
      <video
        src={shown.src}
        aria-label={shown.name}
        className="h-full w-full"
        style={mediaStyle(shown)}
        muted
        playsInline
        preload="metadata"
      />
      <FilmIcon className="absolute top-1 left-1 size-3 text-white/80 drop-shadow" />
    </>
  )
}
