import { useMemo, useRef, useEffect } from "react"
import { FilmIcon } from "lucide-react"
import { useScheduleStore, scheduleActions } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { MediaControls } from "@/components/panels/media-controls"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { slidesForItem } from "@/lib/schedule-slides"
import { objectFitOf } from "@/types/media"
import { cn } from "@/lib/utils"

/**
 * Live controller strip. For a song/presentation it shows the live item's slides
 * (click or ↑/↓ to move the live output to one). For a live image/video it shows
 * media controls — playback, loop/mute, and how it fills the screen — that drive
 * the live output in real time. Independent of Preview: the strip drives Live.
 */
export function SlideStrip() {
  const liveItem = useScheduleStore((s) => s.liveItem)
  const liveSlideIndex = useScheduleStore((s) => s.liveSlideIndex)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  // Scripture passages reflow against the active scripture theme.
  const scriptureTheme = useBroadcastStore((s) => s.themes.find((t) => t.id === s.scriptureThemeId))

  const slides = useMemo(
    () => (liveItem ? slidesForItem(liveItem, scriptureTheme) : []),
    [liveItem, scriptureTheme],
  )

  // Keep the live slide scrolled into view as it advances.
  const liveRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    liveRef.current?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" })
  }, [liveSlideIndex, liveItem])

  // A live image/video → show its media controls instead of slide tiles.
  if (liveItem?.kind === "media" && programMedia) {
    return (
      <div
        data-slot="slide-strip"
        className="flex h-full items-center gap-3 overflow-x-auto rounded-lg border border-border bg-card px-3"
      >
        <div className="h-[72px] w-32 shrink-0 overflow-hidden rounded-md border border-glacier-500/60 bg-black ring-1 ring-glacier-500/50">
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
              <FilmIcon className="absolute left-1 top-1 size-3 text-white/80 drop-shadow" />
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-glacier-400" />
            <span className="truncate text-xs font-medium text-foreground">
              {programMedia.name}
            </span>
            <span className="shrink-0 text-[0.625rem] uppercase tracking-wider text-muted-foreground">
              {programMedia.kind}
            </span>
          </div>
          <MediaControls
            media={programMedia}
            live
            onPatch={(p) => useBroadcastStore.getState().setProgramMedia(p)}
          />
        </div>
      </div>
    )
  }

  return (
    <div
      data-slot="slide-strip"
      className="flex h-full items-center gap-2 overflow-x-auto rounded-lg border border-border bg-card px-2"
    >
      {slides.length === 0 ? (
        <p className="w-full text-center text-xs text-muted-foreground">
          Nothing live — Take a song, verse, or media item to control it here
        </p>
      ) : (
        slides.map((slide, idx) => {
          const firstLine = slide.render.segments[0]?.text?.split("\n")[0] ?? ""
          const isLive = idx === liveSlideIndex
          return (
            <button
              key={slide.id}
              ref={isLive ? liveRef : undefined}
              onClick={() => scheduleActions.selectSlide(idx)}
              className={cn(
                "flex h-[72px] w-40 shrink-0 flex-col gap-1 rounded-md border p-2 text-left transition-colors",
                isLive
                  ? "border-glacier-500/60 bg-glacier-500/10 ring-1 ring-glacier-500/50"
                  : "border-border hover:bg-muted/50",
              )}
            >
              <div className="flex items-center justify-between">
                <span className="text-[0.5625rem] font-medium uppercase tracking-wider text-muted-foreground">
                  {slide.label}
                </span>
                {isLive && (
                  <span className="size-1.5 animate-pulse rounded-full bg-glacier-400" />
                )}
              </div>
              {slide.slide ? (
                <div className="relative flex-1 overflow-hidden rounded bg-black">
                  <ScaledSlideView slide={slide.slide} />
                </div>
              ) : (
                <p className="line-clamp-2 text-[0.6875rem] leading-snug text-foreground/70">
                  {firstLine}
                </p>
              )}
            </button>
          )
        })
      )}
    </div>
  )
}
