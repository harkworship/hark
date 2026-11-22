import { useMemo } from "react"
import {
  ChevronsLeftIcon,
  ChevronsRightIcon,
  FilmIcon,
  GalleryHorizontalEndIcon,
} from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { PanelHeader, PieceMenu, PIECE_TILE } from "@/components/ui/panel-header"
import { useScheduleStore, scheduleActions, useLiveOnAir, programHasSlide } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { MediaControls } from "@/components/panels/media-controls"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slidesForItem } from "@/lib/schedule-slides"
import { objectFitOf } from "@/types/media"
import { cn } from "@/lib/utils"
import type { ScheduleItem } from "@/types"

/** The live item's name for the strip's sub line. */
function itemTitle(item: ScheduleItem): string {
  switch (item.kind) {
    case "scripture":
      return item.reference
    case "media":
      return item.media.name
    case "presentation":
      return item.title
    default:
      return item.number != null ? `${item.number}. ${item.title}` : item.title
  }
}

/** The live item and slide each strip last centred. Kept while it is off the desk. */
const centredBy = new WeakMap<HTMLElement, { item: string | null; slide: number }>()

/**
 * Centre the live slide when the live item or slide changes. A return to the
 * desk only centres for a change made while away, so a strip the operator
 * scrolled stays put. Stable, so it binds once per showing.
 */
function followLive(strip: HTMLDivElement | null) {
  if (!strip) return
  let frame = 0
  const check = (s: { liveItem: ScheduleItem | null; liveSlideIndex: number }) => {
    const now = { item: s.liveItem?.id ?? null, slide: s.liveSlideIndex }
    const seen = centredBy.get(strip)
    // A queued centring is dropped when the live slide is back where it was.
    cancelAnimationFrame(frame)
    if (seen?.item === now.item && seen.slide === now.slide) return
    // After React has drawn the tiles. It only counts once centred, so a strip
    // hidden before the frame centres when it shows again.
    frame = requestAnimationFrame(() => {
      strip
        .querySelector("[data-cursor]")
        ?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" })
      centredBy.set(strip, now)
    })
  }
  check(useScheduleStore.getState())
  const off = useScheduleStore.subscribe(check)
  return () => {
    off()
    cancelAnimationFrame(frame)
  }
}

/** The ··· menu's moves, the same as Home and End. */
function SlidesMenu({ disabled }: { disabled: boolean }) {
  return (
    <>
      <DropdownMenuItem disabled={disabled} onSelect={() => scheduleActions.firstSlide()}>
        <ChevronsLeftIcon />
        First slide
      </DropdownMenuItem>
      <DropdownMenuItem disabled={disabled} onSelect={() => scheduleActions.lastSlide()}>
        <ChevronsRightIcon />
        Last slide
      </DropdownMenuItem>
    </>
  )
}

/**
 * Live controller strip. For a song or presentation it shows the live item's
 * slides, and clicking one or pressing the arrow keys moves the output there.
 * For a live image or video it shows media controls instead. It drives the live
 * output and never touches Preview.
 */
export function SlideStrip() {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const liveSlideId = useScheduleStore((s) => s.liveSlideId)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const onAir = useLiveOnAir()
  // Scripture passages reflow against the active scripture theme.
  const scriptureTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.scriptureThemeId))
  // Hymns split and gain a title slide by the song theme's slide settings.
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))

  const slides = useMemo(
    () => (liveItem ? slidesForItem(liveItem, scriptureTheme, songTheme) : []),
    [liveItem, scriptureTheme, songTheme],
  )
  // A theme change can repaginate the passage after Take. The cursor tile is
  // only red while Program's frame holds its words.
  const cursorSlide = slides[liveSlideIndex]
  const cursorPublished = useBroadcastStore((s) => programHasSlide(s, cursorSlide))

  // A live image or video gets media controls instead of slide tiles.
  if (liveItem?.kind === "media" && programMedia) {
    return (
      <div data-slot="slide-strip" className={cn(PIECE_TILE, "h-full")}>
        <PanelHeader title="Slides">
          <PieceMenu label="Slides options">
            <SlidesMenu disabled={!liveItem} />
          </PieceMenu>
        </PanelHeader>
        <div className="flex min-h-0 flex-1 items-center gap-3 overflow-x-auto px-4 pb-4">
          <div
            data-live
            className="h-[72px] w-32 shrink-0 overflow-hidden rounded-chip border-2 border-live bg-black"
          >
            {programMedia.kind === "image" ? (
              <img
                src={programMedia.src}
                alt={programMedia.name}
                className="h-full w-full"
                style={{ objectFit: objectFitOf(programMedia.fit) }}
              />
            ) : (
              <div className="relative h-full w-full">
                <video
                  src={programMedia.src}
                  className="h-full w-full"
                  style={{ objectFit: objectFitOf(programMedia.fit) }}
                  muted
                  playsInline
                  preload="metadata"
                />
                <FilmIcon className="absolute top-1 left-1 size-3 text-white/80 drop-shadow" />
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span
                data-slot="live-dot"
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-live"
              />
              <span className="truncate text-xs font-medium text-text">{programMedia.name}</span>
              <span className="shrink-0 text-2xs tracking-wider text-text-3 uppercase">
                {programMedia.kind}
              </span>
            </div>
            <MediaControls
              // A new clip starts with no trim drag in progress.
              key={programMedia.id}
              media={programMedia}
              onPatch={(p) => useBroadcastStore.getState().setProgramMedia(p)}
            />
          </div>
        </div>
      </div>
    )
  }

  const count = slides.length
  return (
    <div
      data-slot="slide-strip"
      className={cn(PIECE_TILE, "[container-type:size] h-full [container-name:slides]")}
    >
      <PanelHeader title="Slides" className="pb-0 [@container_slides_(max-height:12rem)]:pt-3">
        <PieceMenu label="Slides options">
          <SlidesMenu disabled={!liveItem} />
        </PieceMenu>
      </PanelHeader>
      {liveItem && count > 0 && (
        <p
          data-slot="slide-strip-sub"
          className="shrink-0 truncate px-4 pt-1 text-sm text-text-2 [@container_slides_(max-height:12rem)]:hidden"
        >
          {itemTitle(liveItem)} · {count} {count === 1 ? "slide" : "slides"}
        </p>
      )}
      <div
        ref={followLive}
        data-slot="slide-strip-row"
        className="flex min-h-0 flex-1 items-stretch gap-2 overflow-x-auto px-4 pt-3 pb-4 [@container_slides_(max-height:12rem)]:pt-1.5 [@container_slides_(max-height:12rem)]:pb-3"
      >
        {count === 0 ? (
          <EmptyState
            inline
            icon={GalleryHorizontalEndIcon}
            title="No slides yet"
            detail="Take a song, verse or presentation and its slides appear here to step through."
          />
        ) : (
          slides.map((slide, idx) => {
            const words = slide.render.segments
              .map((seg) => seg.text)
              .join(" ")
              .replace(/\s+/g, " ")
              .trim()
            // The cursor stays put after Black or Clear so the arrows still
            // work from there, but it is only red while Program shows it. A
            // deck slide is red by the on-air slide's id, since the cursor
            // moves off a slide hidden in the Studio while Program still
            // shows it.
            const isCursor = idx === liveSlideIndex
            const isLive =
              onAir && (slide.slide ? slide.slide.id === liveSlideId : isCursor && cursorPublished)
            return (
              <button
                key={slide.id}
                data-cursor={isCursor || undefined}
                data-live={isLive || undefined}
                onClick={() => scheduleActions.selectSlide(idx)}
                className="group/tile flex min-w-44 flex-1 shrink-0 basis-44 flex-col gap-2 rounded-chip text-left outline-none focus-visible:shadow-focus"
              >
                <div
                  data-slot="slide-tile"
                  className={cn(
                    "relative flex max-h-[104px] min-h-6 w-full flex-1 items-center justify-center overflow-hidden rounded-chip border bg-black",
                    isLive
                      ? "border-2 border-live"
                      : isCursor
                        ? "border-2 border-text"
                        : "border-hairline group-hover/tile:border-control-line",
                  )}
                >
                  {slide.slide ? (
                    <ScaledSlideView slide={slide.slide} />
                  ) : (
                    <p className="line-clamp-3 px-3 text-center text-sm leading-snug font-semibold text-text [@container_slides_(max-height:12rem)]:line-clamp-1 [@container_slides_(max-height:12rem)]:text-compact [@container_slides_(max-height:12rem)]:leading-tight">
                      {words}
                    </p>
                  )}
                </div>
                <span className="flex min-w-0 items-baseline gap-2 text-sm">
                  <span className="truncate font-semibold text-text">{slide.label}</span>
                  {isLive ? (
                    <span data-slot="live-dot" className="shrink-0 text-live">
                      On air
                    </span>
                  ) : isCursor ? (
                    <span className="shrink-0 text-text-2">Cued</span>
                  ) : null}
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
