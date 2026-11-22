import {
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { MediaItem } from "@/types"
import { stickyPatch } from "@/lib/media-patch"
import { cn } from "@/lib/utils"
import { ZoomButtons } from "./frame-controls"
import { MediaControls, Scrubber } from "./media-controls"

// Shown only when the Slides strip's content is at least this wide.
const WIDE = "hidden [@container_slides_(min-width:40rem)]:inline-flex"
const MID = "hidden [@container_slides_(min-width:28rem)]:inline-flex"
const MID_BLOCK = "hidden [@container_slides_(min-width:28rem)]:block"

/**
 * One row above the tiles for the image or video on air while Preview holds
 * something else. It fits the strip's width: wide shows the label, name,
 * restart, times, mute and zoom; mid drops restart, mute, the word and a
 * video's zoom; narrow keeps play, the track and the button for every other
 * control, framing included.
 */
export function LiveMediaBar({
  media,
  onPatch,
}: {
  media: MediaItem
  onPatch: (patch: Partial<MediaItem>) => void
}) {
  const apply = stickyPatch(media, onPatch)
  const isVideo = media.kind === "video"

  return (
    <div data-slot="live-media-bar" className="flex h-8 min-w-0 shrink-0 items-center gap-2">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-live [@container_slides_(min-width:40rem)]:hidden"
      />
      <span
        className={`${WIDE} shrink-0 text-sm leading-[1.4] font-semibold tracking-[-0.005em] text-live`}
      >
        On screen
      </span>
      <span
        title={media.name}
        className={cn(
          MID_BLOCK,
          "min-w-0 truncate text-sm leading-[1.4] tracking-[-0.005em] text-text-2",
          isVideo ? "max-w-48" : "flex-1",
        )}
      >
        {media.name}
      </span>
      {isVideo && (
        <>
          <Button
            variant="outline"
            size="icon-xs"
            title={media.paused ? "Play" : "Pause"}
            onClick={() => apply({ paused: !media.paused })}
            className="shrink-0"
          >
            {media.paused ? <PlayIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
          </Button>
          <Button
            variant="outline"
            size="icon-xs"
            title="Restart from beginning"
            onClick={() => apply({ restartToken: (media.restartToken ?? 0) + 1, paused: false })}
            className={`${WIDE} shrink-0`}
          >
            <RotateCcwIcon className="size-3.5" />
          </Button>
          <div className="min-w-0 flex-1">
            <Scrubber media={media} apply={apply} timesClassName={MID} />
          </div>
          <Button
            variant="outline"
            size="icon-xs"
            title={media.mute ? "Muted" : "Audio on"}
            onClick={() => apply({ mute: !media.mute })}
            className={`${WIDE} shrink-0`}
          >
            {media.mute ? (
              <VolumeXIcon className="size-3.5" />
            ) : (
              <Volume2Icon className="size-3.5" />
            )}
          </Button>
        </>
      )}
      {!isVideo && <span className="flex-1" />}
      <ZoomButtons media={media} apply={apply} className={isVideo ? WIDE : MID} />
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="icon-xs" title="All controls" className="shrink-0">
            <SlidersHorizontalIcon className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(32rem,90vw)]">
          <MediaControls media={media} onPatch={onPatch} />
        </PopoverContent>
      </Popover>
    </div>
  )
}
