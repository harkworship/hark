import { type ReactNode, useMemo } from "react"
import { ChevronLeftIcon, ChevronRightIcon, FilmIcon, GalleryHorizontalEndIcon } from "lucide-react"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/ui/empty-state"
import { PanelHeader } from "@/components/ui/panel-header"
import { PIECE_SHELL } from "@/components/ui/piece"
import {
  useScheduleStore,
  scheduleActions,
  useLiveOnAir,
  programHasSlide,
  previewHasSlide,
  stripCursor,
  stripCursorOf,
  usePreviewHolds,
} from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { LiveMediaBar } from "@/components/panels/live-media-bar"
import { FrameButton } from "@/components/panels/frame-controls"
import { stickyPatch } from "@/lib/media-patch"
import { MediaControls } from "@/components/panels/media-controls"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slidesForItem } from "@/lib/schedule-slides"
import { mediaStyle } from "@/lib/media-frame"
import { cn } from "@/lib/utils"
import type { ScheduleItem, ScheduleSlide } from "@/types"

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
 * scrolled stays put. Stable, so it binds once per showing.
 */
function followCursor(strip: HTMLDivElement | null) {
  if (!strip) return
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
      strip
        .querySelector("[data-cursor]")
        ?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" })
      centredBy.set(strip, now)
    })
  }
  check()
  const offSchedule = useScheduleStore.subscribe(check)
  const offBroadcast = useBroadcastStore.subscribe(check)
  return () => {
    offSchedule()
    offBroadcast()
    cancelAnimationFrame(frame)
  }
}

/**
 * The Slides piece. It shows the slides of the item in Preview, or of the live
 * item while Preview is empty. A click puts a slide in Preview, and ↑ and ↓
 * step Preview through them. A double-click, or Enter on a focused tile, puts
 * it in Preview and Takes it. The tile on screen reads "On screen", even when
 * Preview holds it too. For a live image or video, while the strip follows it,
 * it shows media controls instead.
 */
export function SlideStrip() {
  const cuedItem = useScheduleStore((s) => s.cuedItem)
  const cuedIndex = useScheduleStore((s) => s.cuedIndex)
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const liveSlideId = useScheduleStore((s) => s.liveSlideId)
  const previewHolds = usePreviewHolds()
  const at = stripCursorOf({ cuedItem, cuedIndex, liveItem, liveSlideIndex }, previewHolds)
  const item = at?.item ?? null
  // The strip's item is the live one, so its tiles can be on screen.
  const showsLive = item !== null && item.id === liveItem?.id
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const onAir = useLiveOnAir()
  // Scripture passages reflow against the active scripture theme.
  const scriptureTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.scriptureThemeId))
  // Hymns split and gain a title slide by the song theme's slide settings.
  const songTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.songThemeId))

  const slides = useMemo(
    () => (item ? slidesForItem(item, scriptureTheme, songTheme) : []),
    [item, scriptureTheme, songTheme],
  )
  // A theme change can repaginate the passage after Take, and Preview can hold
  // the live song in another language. The live slide's tile is only red while
  // Program's frame holds its words.
  const liveSlide = showsLive ? slides[liveSlideIndex] : undefined
  const livePublished = useBroadcastStore((s) => programHasSlide(s, liveSlide))
  // The tile Preview shows reads "In preview".
  const previewAt = useBroadcastStore((s) => slides.findIndex((sl) => previewHasSlide(s, sl)))

  // A live image or video gets media controls instead of slide tiles.
  if (showsLive && item.kind === "media" && programMedia) {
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
                style={mediaStyle(programMedia)}
              />
            ) : (
              <div className="relative h-full w-full">
                <video
                  src={programMedia.src}
                  className="h-full w-full"
                  style={mediaStyle(programMedia)}
                  muted
                  playsInline
                  preload="metadata"
                />
                <FilmIcon className="absolute top-1 left-1 size-3 text-white/80 drop-shadow" />
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span
                data-slot="live-dot"
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-live"
              />
              <span className="truncate text-xs font-medium text-text">{programMedia.name}</span>
              <span className="shrink-0 text-2xs tracking-wider text-text-3 uppercase">
                {programMedia.kind}
              </span>
              <span className="flex-1" />
              <FrameButton
                media={programMedia}
                apply={stickyPatch(programMedia, (p) =>
                  useBroadcastStore.getState().setProgramMedia(p),
                )}
              />
            </div>
            <MediaControls
              // A new clip starts with no trim drag in progress.
              key={programMedia.id}
              media={programMedia}
              onPatch={(p) => useBroadcastStore.getState().setProgramMedia(p)}
              noFraming
            />
          </div>
        </div>
      </SlidesShell>
    )
  }

  return (
    <SlidesShell canStep={slides.length > 1}>
      {/* A short piece (a short window or desk row) drops the item line,
          then hides the tile names from sight, so the slides keep the room. */}
      <div className="[container-type:size] flex min-h-0 flex-1 flex-col gap-2 [container-name:slides]">
        {/* A video or image stays on air while Preview holds something else.
            Its controls only live here, so they stay in reach above the tiles. */}
        {!showsLive && liveItem?.kind === "media" && programMedia ? (
          <LiveMediaBar
            key={programMedia.id}
            media={programMedia}
            onPatch={(p) => useBroadcastStore.getState().setProgramMedia(p)}
          />
        ) : (
          item &&
          slides.length > 0 && (
            <p className="shrink-0 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2 [@container_slides_(max-height:8.5rem)]:hidden">
              {itemName(item)} · {slides.length} {slides.length === 1 ? "slide" : "slides"}
            </p>
          )
        )}
        <div
          ref={followCursor}
          data-slot="slide-strip"
          className={cn(
            "min-h-0 flex-1",
            slides.length === 0
              ? "flex items-center"
              : // Four tiles share the width. More scroll sideways. The padding
                // keeps a focused tile's ring inside the scroll box.
                "-m-1 grid auto-cols-[max(8.75rem,calc((100%-2.25rem)/4))] grid-flow-col grid-rows-[minmax(0,1fr)] gap-3 overflow-x-auto p-1",
          )}
        >
          {slides.length === 0 ? (
            <EmptyState
              inline
              icon={GalleryHorizontalEndIcon}
              title="No slides yet"
              detail="Put a song, verse or presentation in Preview and its slides appear here to step through."
            />
          ) : (
            slides.map((slide, idx) => {
              // The cursor is the slide the arrows step Preview from. It stays
              // put after Black or Clear. A live tile is only on screen while
              // Program shows it. A deck slide is on screen by the on-air
              // slide's id, since the live cursor moves off a slide hidden in
              // the Studio while Program still shows it.
              const isLive =
                showsLive &&
                onAir &&
                (slide.slide
                  ? slide.slide.id === liveSlideId
                  : idx === liveSlideIndex && livePublished)
              const inPreview = !isLive && idx === previewAt
              return (
                <SlideTile
                  key={slide.id}
                  slide={slide}
                  state={isLive ? "on-screen" : inPreview ? "in-preview" : "default"}
                  cursor={idx === at?.index}
                  onPreview={() => scheduleActions.previewSlide(idx)}
                  onShow={() => scheduleActions.showSlide(idx)}
                />
              )
            })
          )}
        </div>
      </div>
    </SlidesShell>
  )
}

type TileState = "default" | "in-preview" | "on-screen"

const STATE_WORD: Record<TileState, string> = {
  default: "",
  "in-preview": "In preview",
  "on-screen": "On screen",
}

/**
 * A live slide tile (Figma "Live slide tile"): the slide's words or picture on
 * the monitor black, then its name and state. The ring is drawn inside, so a
 * state never moves the tile: a hairline by default, chalk while Preview holds
 * the slide, red while it is on screen. The cursor in neither state (after
 * Black or Clear, say) keeps a ghost ring so the arrows' place still shows.
 * A click previews the slide. A double-click or Enter shows it, and Enter is
 * kept from the global keys so it never Takes twice.
 */
function SlideTile({
  slide,
  state,
  cursor,
  onPreview,
  onShow,
}: {
  slide: ScheduleSlide
  state: TileState
  cursor: boolean
  onPreview: () => void
  onShow: () => void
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
      data-cursor={cursor || undefined}
      data-live={state === "on-screen" || undefined}
      data-state={state}
      onClick={onPreview}
      onDoubleClick={onShow}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
        e.preventDefault()
        if (!e.repeat) onShow()
      }}
      className="group flex min-h-0 min-w-0 flex-col gap-2 rounded-md text-left outline-none focus-visible:shadow-focus"
    >
      <div
        className={cn(
          "relative flex max-h-26 min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-md bg-[#050508] px-1.5 transition-shadow",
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
        ) : (
          <p className="line-clamp-3 text-center text-sm leading-[1.3] font-semibold tracking-[-0.005em] text-text [@container_slides_(max-height:5rem)]:line-clamp-2">
            {words}
          </p>
        )}
      </div>
      <span className="flex h-5 shrink-0 items-center gap-2 text-sm tracking-[-0.005em] whitespace-nowrap [@container_slides_(max-height:5rem)]:sr-only">
        <span
          className={cn(
            "truncate leading-[1.3] font-semibold",
            state === "default" && !cursor ? "text-text-2" : "text-text",
          )}
        >
          {slide.label}
        </span>
        {state !== "default" && (
          <span className="shrink-0 leading-[1.4] text-text-2">{STATE_WORD[state]}</span>
        )}
      </span>
    </button>
  )
}

/** The item's name on the line above the tiles. Songs go by title alone. */
function itemName(item: ScheduleItem): string {
  if (item.kind === "scripture") return item.reference
  if (item.kind === "media") return item.media.name
  return item.title
}

/**
 * The Slides piece around the strip. More steps Preview through the strip,
 * the same as ↑ and ↓. `slide-strip` stays on the strip, so its buttons are
 * the tiles and nothing else.
 */
function SlidesShell({ canStep, children }: { canStep: boolean; children: ReactNode }) {
  return (
    <div data-slot="slides-piece" className={PIECE_SHELL}>
      <PanelHeader
        title="Slides"
        menu={
          <>
            <DropdownMenuItem
              disabled={!canStep}
              onSelect={() => scheduleActions.previewAdvance(-1)}
            >
              <ChevronLeftIcon />
              Previous slide in Preview
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canStep}
              onSelect={() => scheduleActions.previewAdvance(1)}
            >
              <ChevronRightIcon />
              Next slide in Preview
            </DropdownMenuItem>
          </>
        }
      />
      {children}
    </div>
  )
}
