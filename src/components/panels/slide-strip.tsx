import { type ReactNode, useMemo } from "react"
import { ChevronLeftIcon, ChevronRightIcon, FilmIcon, GalleryHorizontalEndIcon } from "lucide-react"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/ui/empty-state"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import { useScheduleStore, scheduleActions, useLiveOnAir, programHasSlide } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { MediaControls } from "@/components/panels/media-controls"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slidesForItem } from "@/lib/schedule-slides"
import { objectFitOf } from "@/types/media"
import { cn } from "@/lib/utils"
import type { ScheduleItem } from "@/types"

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
      <SlidesShell canStep={false}>
        <div
          data-slot="slide-strip"
          className="flex min-h-0 flex-1 items-center gap-3 overflow-x-auto"
        >
          <div
            data-live
            className="h-[72px] w-32 shrink-0 overflow-hidden rounded-md border border-live bg-black"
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
      </SlidesShell>
    )
  }

  return (
    <SlidesShell canStep={slides.length > 1}>
      <div
        ref={followLive}
        data-slot="slide-strip"
        className="flex min-h-0 flex-1 items-center gap-2 overflow-x-auto"
      >
        {slides.length === 0 ? (
          <EmptyState
            inline
            icon={GalleryHorizontalEndIcon}
            title="No slides yet"
            detail="Take a song, verse or presentation and its slides appear here to step through."
          />
        ) : (
          slides.map((slide, idx) => {
            const firstLine = slide.render.segments[0]?.text?.split("\n")[0] ?? ""
            // The cursor stays put after Black or Clear so the arrows still work
            // from there, but it is only red while Program shows it. A deck
            // slide is red by the on-air slide's id, since the cursor moves off
            // a slide hidden in the Studio while Program still shows it.
            const isCursor = idx === liveSlideIndex
            const isLive =
              onAir && (slide.slide ? slide.slide.id === liveSlideId : isCursor && cursorPublished)
            return (
              <button
                key={slide.id}
                data-cursor={isCursor || undefined}
                data-live={isLive || undefined}
                onClick={() => scheduleActions.selectSlide(idx)}
                className={cn(
                  "flex h-[72px] w-40 shrink-0 flex-col gap-1 rounded-md border p-2 text-left transition-colors",
                  isLive
                    ? "border-live bg-live/10"
                    : isCursor
                      ? "border-sel-edge/50 bg-sel/10"
                      : "border-hairline hover:bg-control-hover",
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-2xs font-medium tracking-wider text-text-3 uppercase">
                    {slide.label}
                  </span>
                  {isLive && (
                    <span
                      data-slot="live-dot"
                      className="size-1.5 animate-pulse rounded-full bg-live"
                    />
                  )}
                </div>
                {slide.slide ? (
                  <div className="relative flex-1 overflow-hidden rounded bg-black">
                    <ScaledSlideView slide={slide.slide} />
                  </div>
                ) : (
                  <p className="line-clamp-2 text-2xs leading-snug text-text/70">{firstLine}</p>
                )}
              </button>
            )
          })
        )}
      </div>
    </SlidesShell>
  )
}

/**
 * The Slides piece around the strip. More steps the live item, the same as
 * the arrow keys. `slide-strip` stays on the strip, so its buttons are the
 * tiles and nothing else.
 */
function SlidesShell({ canStep, children }: { canStep: boolean; children: ReactNode }) {
  return (
    <div data-slot="slides-piece" className={PIECE_SHELL}>
      <PanelHeader
        title="Slides"
        menu={
          <>
            <DropdownMenuItem disabled={!canStep} onSelect={() => scheduleActions.liveAdvance(-1)}>
              <ChevronLeftIcon />
              Previous slide
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canStep} onSelect={() => scheduleActions.liveAdvance(1)}>
              <ChevronRightIcon />
              Next slide
            </DropdownMenuItem>
          </>
        }
      />
      {children}
    </div>
  )
}
