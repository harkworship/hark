import { RotateCcwIcon, SlidersHorizontalIcon, Volume2Icon, VolumeXIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { MediaItem } from "@/types"
import { stickyPatch } from "@/lib/media-patch"
import { cn, TALL_HIT } from "@/lib/utils"
import { ZoomButtons } from "./frame-controls"
import { MediaControls, PlayPauseButton, Scrubber } from "./media-controls"

// Shown only when the bar itself is at least this wide.
const WIDE = "hidden @min-[640px]/bar:inline-flex"
const MID = "hidden @min-[448px]/bar:inline-flex"
const MID_BLOCK = "hidden @min-[448px]/bar:block"

/**
 * One row for the image or video on air. The Slides piece shows it whenever
 * media is on screen, whatever Preview holds, so the controls never move. It
 * fits its own width: wide shows the label, name, restart, times, mute and
 * zoom; mid drops restart, mute, the word and a video's zoom; narrow keeps
 * play, the track and the button for every other control, framing included.
 * An image keeps its name at every width, since it has no track to make room for.
 *
 * With `stage="preview"` it sets up the image or video in Preview before the
 * Take: a chalk dot, the name, zoom and every other setting. Preview has no
 * playhead, so a video's transport and track are left out.
 */
export function LiveMediaBar({
  media,
  onPatch,
  stage = "program",
  roomOff = false,
  allControls = true,
  className,
}: {
  media: MediaItem
  onPatch: (patch: Partial<MediaItem>) => void
  stage?: "program" | "preview"
  /** No screen is on to show it, so the bar of what is on screen isn't red. */
  roomOff?: boolean
  /**
   * Offer zoom, mute and every other setting here. Off while they all show
   * under the bar, so nothing is there twice.
   */
  allControls?: boolean
  className?: string
}) {
  const apply = stickyPatch(media, onPatch)
  const live = stage === "program"
  const isVideo = media.kind === "video"
  // Preview's video has no track, so it lays out like an image.
  const transport = isVideo && live

  return (
    <div
      data-slot="live-media-bar"
      data-stage={stage}
      // Clipped, so the reach of its buttons can't give the box around it a scrollbar.
      className={cn("@container/bar min-w-0 shrink-0 overflow-y-clip", className)}
    >
      <div className="flex h-8 min-w-0 items-center gap-2">
        <span
          aria-hidden
          data-slot={!live ? "preview-dot" : roomOff ? undefined : "live-dot"}
          className={cn(
            "size-2 shrink-0 rounded-full @min-[640px]/bar:hidden",
            !live ? "bg-chalk" : roomOff ? "bg-warning" : "bg-live",
          )}
        />
        <span
          className={cn(
            WIDE,
            "shrink-0 text-sm leading-[1.4] font-semibold tracking-[-0.005em]",
            live && !roomOff ? "text-live" : "text-text",
          )}
        >
          {live ? "On screen" : "In preview"}
        </span>
        <span
          title={media.name}
          className={cn(
            "min-w-0 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2",
            transport ? `${MID_BLOCK} max-w-48` : "flex-1",
          )}
        >
          {media.name}
        </span>
        {transport && (
          <>
            <PlayPauseButton media={media} apply={apply} className="shrink-0" />
            <Button
              variant="outline"
              size="icon-xs"
              title="Restart from beginning"
              onClick={() => apply({ restartToken: (media.restartToken ?? 0) + 1, paused: false })}
              className={cn(TALL_HIT, WIDE, "shrink-0")}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
            <div className="min-w-0 flex-1">
              <Scrubber media={media} apply={apply} timesClassName={MID} />
            </div>
            {allControls && (
              <Button
                variant="outline"
                size="icon-xs"
                title={media.mute ? "Muted" : "Audio on"}
                onClick={() => apply({ mute: !media.mute })}
                className={cn(TALL_HIT, WIDE, "shrink-0")}
              >
                {media.mute ? (
                  <VolumeXIcon className="size-3.5" />
                ) : (
                  <Volume2Icon className="size-3.5" />
                )}
              </Button>
            )}
          </>
        )}
        {allControls && (
          <ZoomButtons media={media} apply={apply} className={transport ? WIDE : MID} />
        )}
        {allControls && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                size="icon-xs"
                title="All controls"
                className={cn(TALL_HIT, "shrink-0")}
              >
                <SlidersHorizontalIcon className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(32rem,90vw)]">
              <MediaControls media={media} onPatch={onPatch} stage={stage} />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  )
}
