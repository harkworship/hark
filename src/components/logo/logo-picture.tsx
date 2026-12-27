import { memo } from "react"
import { DeckThumb } from "@/components/panels/deck-items"
import { VideoThumb } from "@/components/ui/video-thumb"
import type { LogoItem } from "@/engine/logo"
import { mediaStyle } from "@/lib/media-frame"

/** The item as the room would see it, in a 16:9 box: a deck's first slide, or a still of a video. */
export const LogoPicture = memo(function LogoPicture({
  deck,
  media,
  onLength,
  onBroken,
}: LogoItem & {
  /** How long a video is, in seconds, once it has loaded. */
  onLength?: (seconds: number) => void
  onBroken?: () => void
}) {
  if (deck) return <DeckThumb deck={deck} />
  const className = "size-full"
  return media.kind === "image" ? (
    <img
      src={media.src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={onBroken}
      className={className}
      style={mediaStyle(media)}
    />
  ) : (
    <VideoThumb
      src={media.src}
      onError={onBroken}
      onDurationChange={(e) => onLength?.(e.currentTarget.duration)}
      className={className}
      style={mediaStyle(media)}
    />
  )
})
