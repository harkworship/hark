import { useRef } from "react"
import { convertFileSrc } from "@tauri-apps/api/core"
import type { BroadcastTheme } from "@/types"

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
  if (!video?.path) return null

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

  return (
    <video
      ref={videoRef}
      src={convertFileSrc(video.path)}
      autoPlay
      loop={useNativeLoop}
      muted={video.mute}
      playsInline
      onLoadedMetadata={onLoadedMetadata}
      onTimeUpdate={onTimeUpdate}
      className={className}
      style={{ width: "100%", height: "100%", objectFit, display: "block" }}
    />
  )
}
