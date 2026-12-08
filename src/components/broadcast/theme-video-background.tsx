import { useRef } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import type { BroadcastTheme } from "@/types"
import { adjustOf, filterOf, focusOf, objectPosition, videoFilter } from "@/lib/background-adjust"
import { playable } from "@/lib/playable"
import { isLayerHidden } from "@/lib/verse-renderer"

/**
 * Looping video background for a verse or song theme. The verse canvas can't
 * play video, so for a video background the renderer leaves the canvas
 * transparent and this `<video>` plays behind it. `convertFileSrc` turns the
 * stored `path` into a playable URL.
 */
export function ThemeVideoBackground({
  theme,
  className,
}: {
  theme: BroadcastTheme
  className?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const bg = theme.background
  const video = bg.type === "video" ? bg.video : null
  if (!video?.path || isLayerHidden(theme, "background")) return null
  // The preset, blur, brightness and contrast are CSS filters here. The canvas
  // above draws darken, vignette and warmth, as it does for a photo.
  const filter = videoFilter(adjustOf(theme), filterOf(theme))

  const objectFit = video.fit === "stretch" ? "fill" : video.fit
  // Native loop only works for an untrimmed clip. The timeupdate handler below
  // loops a trimmed segment.
  const useNativeLoop = video.loop && (video.inPoint ?? 0) === 0 && video.outPoint == null

  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v || video.outPoint == null || v.currentTime < video.outPoint) return
    if (video.loop) v.currentTime = video.inPoint ?? 0
    else v.pause()
  }

  const onLoadedMetadata = () => {
    const v = videoRef.current
    const start = video.inPoint ?? 0
    if (v && start > 0) {
      try {
        v.currentTime = start
      } catch {
        /* metadata not ready */
      }
    }
  }

  const player = (
    <video
      ref={videoRef}
      src={playable(convertFileSrc(video.path))}
      autoPlay
      loop={useNativeLoop}
      muted={video.mute}
      playsInline
      onLoadedMetadata={onLoadedMetadata}
      onTimeUpdate={onTimeUpdate}
      className={filter ? undefined : className}
      data-theme-video=""
      style={{
        width: "100%",
        height: "100%",
        objectFit,
        objectPosition: objectPosition(focusOf(theme)),
        display: "block",
        filter,
      }}
    />
  )
  if (!filter) return player
  // The blur is in container width units, so the wrapper is the size container.
  return (
    <div className={className} style={{ containerType: "size", overflow: "hidden" }}>
      {player}
    </div>
  )
}
