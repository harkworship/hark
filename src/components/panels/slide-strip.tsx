import { type ReactNode, useCallback, useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, GalleryHorizontalEndIcon } from "lucide-react"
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
  stripCursorOf,
  usePreviewHolds,
} from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { LiveMediaBar } from "@/components/panels/live-media-bar"
import { MediaControls } from "@/components/panels/media-controls"
import { TileStrip } from "@/components/panels/tile-strip"
import { slidesForItem } from "@/lib/schedule-slides"
import type { ScheduleItem, ScheduleSlide } from "@/types"

/**
 * The Slides piece. It shows the slides of the item in Preview, or of the live
 * item while Preview is empty. A click puts a slide in Preview, and ↑ and ↓
 * step Preview through them. A double-click, or Enter on a focused tile, puts
 * it in Preview and Takes it. The tile on screen reads "On screen", even when
 * Preview holds it too.
 *
 * Every state is the same two rows: a line about the item, then its tiles. An
 * image or video is one tile like any other slide. While one is on air, its
 * control bar takes the line's place, whichever item the tiles belong to.
 * Otherwise an image or video in Preview gets its own bar there, to set it up
 * before the Take.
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
  // Only whether there is one. The bar reads the rest, so a zoom or a seek
  // does not draw the tiles again.
  const mediaOnAir = useBroadcastStore((s) => s.programMedia !== null) && liveItem?.kind === "media"
  const mediaInPreview = useBroadcastStore((s) => s.previewMedia !== null)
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
  // The cursor is the slide the arrows step Preview from. It stays put after
  // Black or Clear. A live tile is only on screen while Program shows it. A
  // deck slide is on screen by the on-air slide's id, since the live cursor
  // moves off a slide hidden in the Studio while Program still shows it.
  const liveAt =
    showsLive && onAir
      ? slides.findIndex((slide, idx) =>
          slide.slide ? slide.slide.id === liveSlideId : idx === liveSlideIndex && livePublished,
        )
      : -1

  const [roomy, roomyRef] = useRoomy()

  return (
    <SlidesShell canStep={slides.length > 1}>
      {/* A short piece (a short window or desk row) drops the item line, then
          hides the tile names from sight, so the slides keep the room. One too
          short to stack the bar on the tiles puts them side by side. */}
      <div
        ref={roomyRef}
        className="[container-type:size] flex min-h-0 flex-1 [container-name:slides]"
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 slides-flat:flex-row slides-flat:items-center slides-flat:gap-3">
          {mediaOnAir ? (
            <StagedMedia stage="program" roomy={roomy} />
          ) : mediaInPreview ? (
            <StagedMedia stage="preview" roomy={roomy} />
          ) : (
            item &&
            slides.length > 0 && (
              <p className="shrink-0 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2 slides-short:hidden">
                {itemLine(item, slides)}
              </p>
            )
          )}
          {slides.length === 0 ? (
            <div data-slot="slide-strip" className="flex min-h-0 flex-1 items-center">
              <EmptyState
                inline
                icon={GalleryHorizontalEndIcon}
                title="No slides yet"
                detail="Put a song, verse or presentation in Preview and its slides appear here to step through."
              />
            </div>
          ) : (
            <TileStrip
              slides={slides}
              cursorAt={at?.index ?? -1}
              liveAt={liveAt}
              // The tile on screen says so, even when Preview holds it too.
              previewAt={previewAt === liveAt ? -1 : previewAt}
            />
          )}
        </div>
      </div>
    </SlidesShell>
  )
}

/**
 * The bar for the image or video on air, or else the one in Preview. The
 * controls on air live here, so they stay in reach whatever the tiles show.
 * It alone follows the media's settings. A roomy card shows every setting
 * under the bar, so trim, fit and framing need no popover.
 */
function StagedMedia({ stage, roomy }: { stage: "program" | "preview"; roomy: boolean }) {
  const media = useBroadcastStore((s) => (stage === "program" ? s.programMedia : s.previewMedia))
  if (!media) return null
  const store = useBroadcastStore.getState()
  const onPatch = stage === "program" ? store.setProgramMedia : store.setPreviewMedia
  return (
    // A new clip starts with no trim drag in progress.
    <div key={media.id} className="flex shrink-0 flex-col gap-2 slides-flat:w-36">
      <LiveMediaBar media={media} onPatch={onPatch} stage={stage} allControls={!roomy} />
      {roomy && (
        <div data-slot="inline-media-controls">
          <MediaControls media={media} onPatch={onPatch} stage={stage} noTransport />
        </div>
      )}
    </div>
  )
}

/** The least room, in rem, for the media's full controls above the tiles. */
const ROOMY = { width: 36, height: 24 }

/**
 * Whether the card under the header has room for the media's full controls
 * under its bar. Measured, not a container query, so the controls only mount
 * when they show.
 */
function useRoomy(): [boolean, (el: HTMLDivElement | null) => (() => void) | undefined] {
  const [roomy, setRoomy] = useState(false)
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return
    const check = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      setRoomy(el.clientWidth >= ROOMY.width * rem && el.clientHeight >= ROOMY.height * rem)
    }
    const sized = new ResizeObserver(check)
    sized.observe(el)
    return () => sized.disconnect()
  }, [])
  return [roomy, ref]
}

/** The line above the tiles: the item's name and how much there is of it. */
function itemLine(item: ScheduleItem, slides: ScheduleSlide[]): string {
  // An image or video is always one tile, so its kind says more than a count.
  if (item.kind === "media") {
    return `${item.media.name} · ${item.media.kind === "image" ? "Image" : "Video"}`
  }
  // Songs go by title alone.
  const name = item.kind === "scripture" ? item.reference : item.title
  return `${name} · ${slides.length} ${slides.length === 1 ? "slide" : "slides"}`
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
