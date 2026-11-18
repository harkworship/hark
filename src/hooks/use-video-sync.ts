import { useEffect, useRef, type RefObject } from "react"
import { syncVideo } from "@/lib/media-trim"
import type { MediaItem } from "@/types"

/** Steer a mounted video from the operator's media controls without remounting it. */
export function useVideoSync(
  videoRef: RefObject<HTMLVideoElement | null>,
  media: MediaItem,
  withVolume: boolean,
): void {
  const applied = useRef<ReturnType<typeof syncVideo> | null>(null)
  useEffect(() => {
    const v = videoRef.current
    if (v) applied.current = syncVideo(v, media, applied.current, withVolume)
  }, [videoRef, media, withVolume])
}
